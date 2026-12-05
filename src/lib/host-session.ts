/**
 * Host (Mac, Chrome) session: tab-audio capture + one WebRTC call per listener.
 * Framework-agnostic; the React page subscribes to snapshots.
 */

import { DEFAULT_SETTINGS, STATS_INTERVAL_MS, type AudioSettings } from "./config";
import { mungeOpus } from "./sdp";
import {
  createPeer,
  hostIdForRoom,
  SignalingError,
  type Link,
  type MediaLink,
  type Message,
  type SignalingPeer,
} from "./signaling";
import { collectStats, EMPTY_STATS, type LinkStats, type StatsCursor } from "./stats";
import { startSyncSource, type SyncTestSource } from "./synctest";
import { detectCaptureBrowser, generateRoomCode, humanError, UNSUPPORTED_CAPTURE_MESSAGE } from "./ui";

export type ListenerState = "waiting" | "calling" | "connecting" | "connected" | "failed";

export interface ListenerInfo {
  id: string;
  name: string;
  state: ListenerState;
  /** Sender-side view (RTT from RTCP, bitrate). */
  send: LinkStats;
  /** Receiver-side view reported by the phone (jitter buffer, true latency). */
  recv: LinkStats | null;
}

export type HostPhase = "connecting" | "ready" | "picking" | "sharing";

export interface LatencyLogEntry {
  label: string;
  samples: number;
  avgMs: number | null;
}

export interface HostSnapshot {
  phase: HostPhase;
  room: string | null;
  signalingOnline: boolean;
  error: string | null;
  /** True when the last share had no audio track (show "Try again"). */
  noAudio: boolean;
  syncTest: boolean;
  settings: AudioSettings;
  listeners: ListenerInfo[];
  log: LatencyLogEntry[];
}

interface ListenerEntry {
  info: ListenerInfo;
  link: Link;
  media: MediaLink | null;
  cursor?: StatsCursor;
}

const ROOM_KEY = "syncear.room";

export const settingsLabel = (s: AudioSettings) => `ptime ${s.ptime} ms · ${s.bitrate / 1000}k · FEC ${s.fec ? "on" : "off"}`;

export class HostSession {
  private peer: SignalingPeer | null = null;
  private listeners = new Map<string, ListenerEntry>();
  private subs = new Set<() => void>();
  private captureStream: MediaStream | null = null;
  private audioTrack: MediaStreamTrack | null = null;
  private sync: SyncTestSource | null = null;
  private statsTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private reconnectDelay = 1000;
  private destroyed = false;
  private flashCb: () => void = () => undefined;
  private logMap = new Map<string, { sum: number; n: number }>();

  private state: HostSnapshot = {
    phase: "connecting",
    room: null,
    signalingOnline: false,
    error: null,
    noAudio: false,
    syncTest: false,
    settings: { ...DEFAULT_SETTINGS },
    listeners: [],
    log: [],
  };

  /* ---------------- subscription ---------------- */

  subscribe(cb: () => void): () => void {
    this.subs.add(cb);
    return () => this.subs.delete(cb);
  }

  getSnapshot = (): HostSnapshot => this.state;

  private emit(patch: Partial<HostSnapshot> = {}) {
    this.state = {
      ...this.state,
      ...patch,
      listeners: [...this.listeners.values()].map((l) => ({ ...l.info })),
      log: [...this.logMap].map(([label, v]) => ({ label, samples: v.n, avgMs: v.n ? v.sum / v.n : null })),
    };
    this.subs.forEach((cb) => cb());
  }

  /** Called on every sync-test beep (page flashes the screen). */
  onFlash(cb: () => void) {
    this.flashCb = cb;
  }

  /* ---------------- signaling ---------------- */

  /** Register `syncear-<ROOM>` with the signaling server. */
  async init(): Promise<void> {
    let room = sessionStorage.getItem(ROOM_KEY) ?? generateRoomCode();
    for (let attempt = 0; attempt < 4 && !this.destroyed; attempt++) {
      try {
        const peer = await createPeer(hostIdForRoom(room));
        if (this.destroyed) {
          peer.destroy();
          return;
        }
        this.peer = peer;
        try {
          sessionStorage.setItem(ROOM_KEY, room);
        } catch {
          /* ignore */
        }
        this.wirePeer(peer);
        this.emit({ room, signalingOnline: true, phase: this.audioTrack ? "sharing" : "ready", error: null });
        this.startStatsLoop();
        return;
      } catch (e) {
        if (e instanceof SignalingError && e.kind === "id-taken") {
          room = generateRoomCode(); // collision or a stale tab: pick a fresh code
          continue;
        }
        this.emit({ error: humanError(e, "Couldn't connect to the signaling server"), signalingOnline: false });
        this.scheduleReinit();
        return;
      }
    }
    this.emit({ error: "Couldn't get a free room code. Close other EarSync tabs and reload." });
  }

  private scheduleReinit() {
    if (this.destroyed || this.reconnectTimer !== null) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.init();
    }, this.reconnectDelay);
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 10000);
  }

  private wirePeer(peer: SignalingPeer) {
    peer.onLink((link) => this.onListenerLink(link));
    peer.onDisconnected(() => {
      // Lost the signaling server. Existing P2P audio keeps flowing; new
      // listeners can't join until we're back. Retry every 3 s.
      this.emit({ signalingOnline: false });
      const retry = () => {
        if (this.destroyed || !this.peer || this.peer.destroyed || this.state.signalingOnline) return;
        this.peer.reconnect();
        window.setTimeout(retry, 3000);
      };
      retry();
    });
    peer.onReconnected(() => this.markOnline());
    peer.onError((e) => {
      if (e.kind === "network") this.emit({ signalingOnline: false });
      else if (e.kind !== "peer-unavailable") console.warn("[host] signaling error", e);
    });
  }

  private markOnline() {
    if (!this.state.signalingOnline) this.emit({ signalingOnline: true });
  }

  private onListenerLink(link: Link) {
    this.markOnline(); // a new connection proves we're registered again
    const existing = this.listeners.get(link.remoteId);
    if (existing) existing.link.close();
    const entry: ListenerEntry = {
      info: { id: link.remoteId, name: "Listener", state: "waiting", send: EMPTY_STATS, recv: null },
      link,
      media: null,
    };
    this.listeners.set(link.remoteId, entry);

    link.onMessage((msg) => this.onListenerMessage(entry, msg));
    link.onClose(() => {
      if (this.listeners.get(link.remoteId) !== entry) return;
      entry.media?.close();
      this.listeners.delete(link.remoteId);
      this.emit();
    });
    this.emit();
  }

  private onListenerMessage(entry: ListenerEntry, msg: Message) {
    switch (msg.type) {
      case "hello":
        entry.info.name = (msg.name || "Listener").slice(0, 32);
        entry.link.send({ type: "settings", settings: this.state.settings });
        if (this.state.syncTest) entry.link.send({ type: "synctest", on: true });
        if (this.outgoingTrack) this.callListener(entry);
        else entry.link.send({ type: "ended" }); // "connected, waiting for the host to share"
        this.emit();
        break;
      case "stats":
        entry.info.recv = msg.stats;
        if (msg.stats.estLatencyMs !== null) {
          const key = settingsLabel(this.state.settings) + (this.state.syncTest ? " (sync test)" : "");
          const cur = this.logMap.get(key) ?? { sum: 0, n: 0 };
          cur.sum += msg.stats.estLatencyMs;
          cur.n += 1;
          this.logMap.set(key, cur);
        }
        break;
      default:
        break;
    }
  }

  /* ---------------- media ---------------- */

  /** The track listeners should currently receive. */
  private get outgoingTrack(): MediaStreamTrack | null {
    return this.sync?.track ?? this.audioTrack;
  }

  private callListener(entry: ListenerEntry) {
    const track = this.outgoingTrack;
    if (!this.peer || !track) return;
    entry.media?.close();
    const s = this.state.settings;
    let media: MediaLink;
    try {
      media = this.peer.call(entry.info.id, new MediaStream([track]), (sdp) =>
        mungeOpus(sdp, { ptime: s.ptime, bitrate: s.bitrate, fec: s.fec, stereo: true }),
      );
    } catch (e) {
      entry.info.state = "failed";
      this.emit({ error: humanError(e, `Couldn't call ${entry.info.name}`) });
      return;
    }
    entry.media = media;
    entry.cursor = undefined;
    entry.info.state = "calling";
    entry.info.send = EMPTY_STATS;

    const pc = media.pc;
    if (pc) {
      const onState = () => {
        if (entry.media !== media) return;
        switch (pc.connectionState) {
          case "connecting":
            entry.info.state = "connecting";
            break;
          case "connected":
            entry.info.state = "connected";
            void this.applySenderParams(pc);
            break;
          case "failed":
            entry.info.state = "failed";
            break;
          default:
            break;
        }
        this.emit();
      };
      pc.addEventListener("connectionstatechange", onState);
    }
    media.onClose(() => {
      if (entry.media !== media) return;
      entry.media = null;
      entry.info.state = "waiting";
      this.emit();
    });
    media.onError((e) => {
      console.warn("[host] call error", entry.info.id, e);
    });
  }

  /** maxBitrate + high priority on the audio sender (feature-detected). */
  private async applySenderParams(pc: RTCPeerConnection) {
    const sender = pc.getSenders().find((x) => x.track?.kind === "audio");
    if (!sender) return;
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
      const enc = params.encodings[0] as RTCRtpEncodingParameters & {
        priority?: RTCPriorityType;
        networkPriority?: RTCPriorityType;
      };
      enc.maxBitrate = this.state.settings.bitrate;
      enc.priority = "high";
      enc.networkPriority = "high";
      await sender.setParameters(params);
    } catch (e) {
      console.warn("[host] setParameters not fully supported:", e);
    }
  }

  /**
   * Start capturing. MUST be called from a click handler (getDisplayMedia
   * requires a user gesture).
   */
  async startSharing(playOnMac: boolean): Promise<void> {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      this.emit({ error: "This browser can't share tab audio. Use Google Chrome on your Mac." });
      return;
    }
    this.emit({ phase: "picking", error: null, noAudio: false });
    let stream: MediaStream;
    try {
      const options = {
        video: true, // required by Chrome; never sent
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 2,
          sampleRate: 48000,
          suppressLocalAudioPlayback: !playOnMac,
        },
        preferCurrentTab: false,
        selfBrowserSurface: "exclude",
        surfaceSwitching: "include",
        systemAudio: "include",
      } as DisplayMediaStreamOptions;
      stream = await navigator.mediaDevices.getDisplayMedia(options);
    } catch (e) {
      const cancelled = e instanceof DOMException && e.name === "NotAllowedError";
      const browser = detectCaptureBrowser();
      this.emit({
        phase: this.peer ? "ready" : "connecting",
        error: cancelled
          ? "Sharing was cancelled. Click Start sharing to try again."
          : !browser.canShareTabAudio
            ? UNSUPPORTED_CAPTURE_MESSAGE(browser.name) // e.g. Firefox/Zen throw NotFoundError when audio is requested
            : humanError(e, "Couldn't start sharing"),
      });
      return;
    }

    const audio = stream.getAudioTracks()[0];
    if (!audio) {
      stream.getTracks().forEach((t) => t.stop());
      this.emit({ phase: "ready", noAudio: true });
      return;
    }

    // Keep the video track alive (stopping it can end the whole capture in some
    // Chrome versions) but never send it.
    const video = stream.getVideoTracks()[0];
    if (video) {
      video.enabled = false;
      video.addEventListener("ended", () => this.stopSharing());
    }
    audio.contentHint = "music";
    audio.addEventListener("ended", () => this.stopSharing()); // Chrome's "Stop sharing" bar

    this.captureStream = stream;
    this.audioTrack = audio;
    this.emit({ phase: "sharing" });

    // Call everyone who's already waiting.
    for (const entry of this.listeners.values()) {
      entry.link.send({ type: "settings", settings: this.state.settings });
      this.callListener(entry);
    }
    this.emit();
  }

  /** Stop all tracks and calls. Listeners stay connected and wait. */
  stopSharing(): void {
    if (!this.captureStream && !this.sync) return;
    this.stopSyncTest(false);
    this.captureStream?.getTracks().forEach((t) => t.stop());
    this.captureStream = null;
    this.audioTrack = null;
    for (const entry of this.listeners.values()) {
      entry.link.send({ type: "ended" });
      entry.media?.close();
      entry.media = null;
      entry.info.state = "waiting";
      entry.info.send = EMPTY_STATS;
      entry.info.recv = null;
    }
    this.emit({ phase: this.peer ? "ready" : "connecting", syncTest: false });
  }

  kick(id: string): void {
    const entry = this.listeners.get(id);
    if (!entry) return;
    entry.link.send({ type: "kick" });
    entry.media?.close();
    this.listeners.delete(id);
    // Give the kick message a moment to flush before closing the channel.
    window.setTimeout(() => entry.link.close(), 300);
    this.emit();
  }

  /** Debug: change Opus/bitrate settings live → re-call every listener. */
  setSettings(settings: AudioSettings): void {
    this.emit({ settings });
    if (!this.outgoingTrack) return;
    for (const entry of this.listeners.values()) {
      entry.link.send({ type: "settings", settings });
      this.callListener(entry);
    }
    this.emit();
  }

  /* ---------------- sync test ---------------- */

  async toggleSyncTest(playLocally: boolean): Promise<void> {
    if (this.sync) {
      this.stopSyncTest(true);
      return;
    }
    try {
      this.sync = await startSyncSource(() => this.flashCb(), playLocally);
    } catch (e) {
      this.emit({ error: humanError(e, "Couldn't start the sync test") });
      return;
    }
    await this.replaceOutgoing(this.sync.track);
    for (const entry of this.listeners.values()) {
      entry.link.send({ type: "synctest", on: true });
      if (!entry.media) this.callListener(entry);
    }
    this.emit({ syncTest: true });
  }

  private stopSyncTest(emit: boolean) {
    if (!this.sync) return;
    const s = this.sync;
    this.sync = null;
    if (this.audioTrack) {
      void this.replaceOutgoing(this.audioTrack);
    } else {
      // No tab audio to go back to: end the calls.
      for (const entry of this.listeners.values()) {
        entry.media?.close();
        entry.media = null;
        entry.info.state = "waiting";
      }
    }
    for (const entry of this.listeners.values()) entry.link.send({ type: "synctest", on: false });
    s.stop();
    if (emit) this.emit({ syncTest: false });
  }

  /** Swap the audio on every live call without renegotiating. */
  private async replaceOutgoing(track: MediaStreamTrack) {
    await Promise.all(
      [...this.listeners.values()].map(async (entry) => {
        const pc = entry.media?.pc;
        const sender = pc?.getSenders().find((s) => s.track?.kind === "audio" || s.track === null);
        if (!sender) return;
        try {
          await sender.replaceTrack(track);
        } catch (e) {
          console.warn("[host] replaceTrack failed, re-calling", e);
          this.callListener(entry);
        }
      }),
    );
  }

  /* ---------------- stats ---------------- */

  private startStatsLoop() {
    if (this.statsTimer !== null) return;
    this.statsTimer = window.setInterval(() => void this.pollStats(), STATS_INTERVAL_MS);
  }

  private async pollStats() {
    const entries = [...this.listeners.values()];
    if (entries.length === 0) return;
    await Promise.all(
      entries.map(async (entry) => {
        const pc = entry.media?.pc;
        if (!pc || pc.connectionState === "closed") return;
        try {
          const { stats, cursor } = await collectStats(pc, "send", this.state.settings.ptime, entry.cursor);
          entry.info.send = stats;
          entry.cursor = cursor;
        } catch {
          /* pc closed mid-call; ignore */
        }
      }),
    );
    this.emit();
  }

  /* ---------------- teardown ---------------- */

  destroy(): void {
    this.destroyed = true;
    this.stopSharing();
    if (this.statsTimer !== null) window.clearInterval(this.statsTimer);
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    for (const entry of this.listeners.values()) entry.link.close();
    this.listeners.clear();
    this.peer?.destroy();
    this.peer = null;
    this.subs.clear();
  }

  clearError(): void {
    this.emit({ error: null, noAudio: false });
  }
}
