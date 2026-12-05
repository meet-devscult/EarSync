/**
 * Listener (iPhone, Safari) session.
 *
 * Flow: create Peer → data link to `syncear-<ROOM>` → send hello → host calls
 * us → answer receive-only (with munged SDP) → play in an <audio> element.
 *
 * Playback is a media element, NOT Web Audio: the iOS silent switch mutes
 * Web Audio but not media elements.
 */

import { DEFAULT_SETTINGS, RECONNECT_MAX_MS, RECONNECT_MIN_MS, STATS_INTERVAL_MS, type AudioSettings } from "./config";
import { mungeOpus } from "./sdp";
import {
  createPeer,
  hostIdForRoom,
  SignalingError,
  type IncomingCall,
  type Link,
  type MediaLink,
  type Message,
  type SignalingPeer,
} from "./signaling";
import { collectStats, EMPTY_STATS, type LinkStats, type StatsCursor } from "./stats";
import { flash, startPeakDetector, type PeakDetector } from "./synctest";
import { humanError } from "./ui";

export type ListenStatus =
  | "idle"
  | "connecting"
  | "waiting" // connected to host, host isn't sharing yet
  | "listening"
  | "reconnecting"
  | "ended" // host stopped sharing (we keep waiting)
  | "kicked"
  | "needs-tap" // audio.play() was rejected
  | "error";

export interface ListenSnapshot {
  status: ListenStatus;
  message: string | null;
  stats: LinkStats;
  settings: AudioSettings;
  syncTest: boolean;
  /** Sync test is on but the peak detector needs a tap to start. */
  syncNeedsTap: boolean;
  wakeLock: boolean;
}

/** 0.1 s of silent 8 kHz mono WAV — used to "unlock" the <audio> element in the tap handler. */
function silentWavDataUri(): string {
  const samples = 800;
  const buf = new ArrayBuffer(44 + samples);
  const v = new DataView(buf);
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF");
  v.setUint32(4, 36 + samples, true);
  w(8, "WAVE");
  w(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, 8000, true);
  v.setUint32(28, 8000, true);
  v.setUint16(32, 1, true);
  v.setUint16(34, 8, true);
  w(36, "data");
  v.setUint32(40, samples, true);
  for (let i = 0; i < samples; i++) v.setUint8(44 + i, 128); // 8-bit silence
  let bin = "";
  new Uint8Array(buf).forEach((b) => (bin += String.fromCharCode(b)));
  return `data:audio/wav;base64,${btoa(bin)}`;
}

type WakeLockSentinelLike = { release(): Promise<void>; addEventListener(t: "release", cb: () => void): void };

export class ListenerSession {
  private peer: SignalingPeer | null = null;
  private link: Link | null = null;
  private media: MediaLink | null = null;
  private stream: MediaStream | null = null;
  private subs = new Set<() => void>();
  private active = false; // user wants to listen
  private attempt = 0;
  private reconnectTimer: number | null = null;
  private callWatchdog: number | null = null;
  private statsTimer: number | null = null;
  private cursor: StatsCursor | undefined;
  private wakeLock: WakeLockSentinelLike | null = null;
  private detector: PeakDetector | null = null;
  private flashEl: HTMLElement | null = null;
  private connecting = false;
  private hadAudio = false;

  private state: ListenSnapshot = {
    status: "idle",
    message: null,
    stats: EMPTY_STATS,
    settings: { ...DEFAULT_SETTINGS },
    syncTest: false,
    syncNeedsTap: false,
    wakeLock: false,
  };

  constructor(
    private audio: HTMLAudioElement,
    private room: string,
    private name: string,
  ) {
    document.addEventListener("visibilitychange", this.onVisibility);
  }

  subscribe(cb: () => void): () => void {
    this.subs.add(cb);
    return () => this.subs.delete(cb);
  }

  getSnapshot = (): ListenSnapshot => this.state;

  private emit(patch: Partial<ListenSnapshot>) {
    this.state = { ...this.state, ...patch };
    this.subs.forEach((cb) => cb());
  }

  setFlashElement(el: HTMLElement | null) {
    this.flashEl = el;
  }

  /* ---------------- start / stop ---------------- */

  /** Call from the "Tap to listen" handler (user gesture). */
  start(): void {
    this.active = true;
    this.attempt = 0;
    this.unlockAudio();
    void this.requestWakeLock();
    void this.connect();
  }

  /** iOS: play *something* inside the gesture so later play() calls are allowed. */
  private unlockAudio() {
    try {
      const nav = navigator as Navigator & { audioSession?: { type: string } };
      // iOS 17+: "playback" ignores the silent switch for everything on the page.
      if (nav.audioSession) nav.audioSession.type = "playback";
    } catch {
      /* ignore */
    }
    if (this.audio.srcObject) {
      void this.audio.play().catch(() => undefined);
      return;
    }
    this.audio.src = silentWavDataUri();
    this.audio.play().catch(() => undefined);
  }

  /** "Tap again" handler, and the sync detector arming tap. */
  async retryPlay(): Promise<void> {
    try {
      await this.audio.play();
      if (this.state.status === "needs-tap") this.emit({ status: "listening", message: null });
    } catch (e) {
      this.emit({ status: "needs-tap", message: humanError(e, "Playback blocked") });
    }
    if (this.state.syncTest && !this.detector) void this.armDetector();
  }

  stop(): void {
    this.active = false;
    this.teardown();
    void this.releaseWakeLock();
    this.emit({ status: "idle", message: null, stats: EMPTY_STATS });
  }

  destroy(): void {
    this.stop();
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.subs.clear();
  }

  private teardown() {
    this.clearTimers();
    this.detector?.stop();
    this.detector = null;
    this.media?.close();
    this.media = null;
    this.link?.close();
    this.link = null;
    this.peer?.destroy();
    this.peer = null;
    this.stream = null;
    this.audio.pause();
    this.audio.srcObject = null;
    this.audio.removeAttribute("src");
  }

  private clearTimers() {
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    if (this.callWatchdog !== null) window.clearTimeout(this.callWatchdog);
    if (this.statsTimer !== null) window.clearInterval(this.statsTimer);
    this.reconnectTimer = this.callWatchdog = this.statsTimer = null;
  }

  /* ---------------- connection ---------------- */

  private async connect(): Promise<void> {
    if (!this.active || this.connecting) return;
    this.connecting = true;
    this.emit({ status: this.attempt === 0 ? "connecting" : "reconnecting", message: null });
    try {
      if (!this.peer || this.peer.destroyed) {
        this.peer = await createPeer();
        this.wirePeer(this.peer);
      }
      const link = await this.peer.connect(hostIdForRoom(this.room));
      if (!this.active) {
        link.close();
        return;
      }
      this.link?.close();
      this.link = link;
      link.onMessage((m) => this.onMessage(m));
      link.onClose(() => {
        if (this.link !== link) return;
        this.link = null;
        if (this.state.status !== "kicked") this.scheduleReconnect("Lost connection to the host.");
      });
      link.send({ type: "hello", name: this.name });
      this.armCallWatchdog();
    } catch (e) {
      const msg =
        e instanceof SignalingError && e.kind === "peer-unavailable"
          ? `No host is sharing room ${this.room} right now. Retrying…`
          : humanError(e, "Couldn't connect");
      if (e instanceof SignalingError && e.kind !== "peer-unavailable") {
        this.peer?.destroy();
        this.peer = null;
      }
      this.scheduleReconnect(msg);
    } finally {
      this.connecting = false;
    }
  }

  private wirePeer(peer: SignalingPeer) {
    peer.onCall((call) => this.onIncomingCall(call));
    peer.onDisconnected(() => {
      // Signaling server dropped us; P2P audio may still flow. Re-register.
      if (this.active) peer.reconnect();
    });
    peer.onError((e) => {
      if (e.kind === "network" && this.active && !this.media) this.scheduleReconnect(e.message, true);
    });
  }

  private scheduleReconnect(message: string, freshPeer = false) {
    if (!this.active || this.state.status === "kicked") return;
    if (this.reconnectTimer !== null) return;
    if (freshPeer) {
      this.peer?.destroy();
      this.peer = null;
    }
    const base = Math.min(RECONNECT_MIN_MS * 2 ** this.attempt, RECONNECT_MAX_MS);
    const delay = base * (0.8 + Math.random() * 0.4);
    this.attempt++;
    this.emit({ status: "reconnecting", message });
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  /** If we said hello but no call arrives, say hello again (or reconnect). */
  private armCallWatchdog() {
    if (this.callWatchdog !== null) window.clearTimeout(this.callWatchdog);
    this.callWatchdog = window.setTimeout(() => {
      this.callWatchdog = null;
      if (!this.active || this.media || ["waiting", "ended", "kicked"].includes(this.state.status)) return;
      // (waiting/ended: the host will call us when it starts sharing)
      if (this.link) {
        this.link.send({ type: "hello", name: this.name });
        this.armCallWatchdog();
      } else this.scheduleReconnect("Waiting for the host…");
    }, 5000);
  }

  private onMessage(msg: Message) {
    switch (msg.type) {
      case "settings":
        this.emit({ settings: msg.settings });
        break;
      case "ended":
        this.dropMedia();
        if (this.hadAudio)
          this.emit({ status: "ended", message: "The host stopped sharing. You'll hear audio again as soon as they restart." });
        else this.emit({ status: "waiting", message: "Connected. Waiting for the host to start sharing…" });
        break;
      case "sharing":
        this.link?.send({ type: "hello", name: this.name });
        break;
      case "kick":
        this.active = false;
        this.teardown();
        void this.releaseWakeLock();
        this.emit({ status: "kicked", message: "The host removed you from this room." });
        break;
      case "synctest":
        this.emit({ syncTest: msg.on });
        if (msg.on) void this.armDetector();
        else {
          this.detector?.stop();
          this.detector = null;
          this.emit({ syncNeedsTap: false });
        }
        break;
      default:
        break;
    }
  }

  private dropMedia() {
    this.media?.close();
    this.media = null;
    if (this.statsTimer !== null) window.clearInterval(this.statsTimer);
    this.statsTimer = null;
    this.emit({ stats: EMPTY_STATS });
  }

  /* ---------------- media ---------------- */

  private onIncomingCall(call: IncomingCall) {
    if (!this.active) {
      call.reject();
      return;
    }
    if (this.callWatchdog !== null) window.clearTimeout(this.callWatchdog);
    this.callWatchdog = null;
    const old = this.media;
    const s = this.state.settings;
    const media = call.answer((sdp) => mungeOpus(sdp, { ptime: s.ptime, bitrate: s.bitrate, fec: s.fec, stereo: true }));
    this.media = media;
    old?.close();
    this.cursor = undefined;

    const pc = media.pc;
    if (pc) {
      this.tuneReceivers(pc);
      pc.addEventListener("track", () => this.tuneReceivers(pc));
      pc.addEventListener("connectionstatechange", () => {
        if (this.media !== media) return;
        if (pc.connectionState === "failed") {
          this.dropMedia();
          this.emit({ status: "reconnecting", message: "Audio connection failed. Asking the host to call again…" });
          if (this.link) {
            this.link.send({ type: "hello", name: this.name });
            this.armCallWatchdog();
          } else this.scheduleReconnect("Audio connection failed.");
        }
      });
    }

    media.onStream((stream) => {
      if (this.media !== media) return;
      this.stream = stream;
      this.hadAudio = true;
      this.audio.removeAttribute("src");
      this.audio.srcObject = stream;
      this.attempt = 0;
      this.audio
        .play()
        .then(() => this.emit({ status: "listening", message: null }))
        .catch((e) => this.emit({ status: "needs-tap", message: humanError(e, "Playback blocked") }));
      this.startStats(pc);
      if (this.state.syncTest) void this.armDetector();
    });

    media.onClose(() => {
      if (this.media !== media) return; // replaced by a newer call (settings change)
      this.dropMedia();
      if (!this.active || this.state.status === "ended" || this.state.status === "kicked") return;
      this.emit({ status: "reconnecting", message: "Audio stopped. Reconnecting…" });
      this.armCallWatchdog();
    });
    media.onError((e) => console.warn("[listen] call error", e));
  }

  /** Ask for the smallest jitter buffer the browser allows (feature-detected). */
  private tuneReceivers(pc: RTCPeerConnection) {
    for (const r of pc.getReceivers()) {
      const rr = r as unknown as Record<string, unknown>;
      try {
        if ("jitterBufferTarget" in r) rr.jitterBufferTarget = 0;
        else if ("playoutDelayHint" in r) rr.playoutDelayHint = 0; // older Chrome name
      } catch {
        /* unsupported: ignore */
      }
    }
  }

  private startStats(pc: RTCPeerConnection | undefined) {
    if (!pc) return;
    if (this.statsTimer !== null) window.clearInterval(this.statsTimer);
    this.statsTimer = window.setInterval(async () => {
      if (pc.connectionState === "closed") return;
      try {
        const { stats, cursor } = await collectStats(pc, "recv", this.state.settings.ptime, this.cursor);
        this.cursor = cursor;
        this.emit({ stats });
        this.link?.send({ type: "stats", stats });
      } catch {
        /* closed mid-poll */
      }
    }, STATS_INTERVAL_MS);
  }

  /* ---------------- sync test ---------------- */

  private async armDetector() {
    if (this.detector || !this.stream) return;
    try {
      this.detector = await startPeakDetector(this.stream, () => flash(this.flashEl));
      this.emit({ syncNeedsTap: false });
    } catch {
      this.emit({ syncNeedsTap: true });
    }
  }

  /* ---------------- wake lock ---------------- */

  private async requestWakeLock() {
    const nav = navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<WakeLockSentinelLike> } };
    if (!nav.wakeLock || this.wakeLock) return;
    try {
      const lock = await nav.wakeLock.request("screen");
      this.wakeLock = lock;
      this.emit({ wakeLock: true });
      lock.addEventListener("release", () => {
        if (this.wakeLock === lock) this.wakeLock = null;
        this.emit({ wakeLock: false });
      });
    } catch {
      this.emit({ wakeLock: false }); // low battery mode, not visible, unsupported…
    }
  }

  private async releaseWakeLock() {
    const lock = this.wakeLock;
    this.wakeLock = null;
    try {
      await lock?.release();
    } catch {
      /* ignore */
    }
    this.emit({ wakeLock: false });
  }

  private onVisibility = () => {
    if (document.visibilityState !== "visible" || !this.active) return;
    void this.requestWakeLock();
    // Safari may have suspended us; nudge playback and the connection.
    if (this.audio.srcObject && this.audio.paused) void this.audio.play().catch(() => this.emit({ status: "needs-tap" }));
    if (!this.link && this.reconnectTimer === null) void this.connect();
  };
}
