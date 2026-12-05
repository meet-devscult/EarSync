"use client";

import { Brand } from "../Brand";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { ListenerSession, type ListenSnapshot, type ListenStatus } from "@/lib/listener-session";
import { formatMs, formatNum, isValidRoomCode, normalizeRoomCode, storageGet, storageSet } from "@/lib/ui";

const NAME_KEY = "syncear.name";
const EMPTY_UNSUB = () => () => undefined;

const STATUS_TEXT: Record<ListenStatus, string> = {
  idle: "Ready",
  connecting: "Connecting…",
  waiting: "Connected",
  listening: "Listening",
  reconnecting: "Reconnecting…",
  ended: "Host ended",
  kicked: "Removed",
  "needs-tap": "Tap again",
  error: "Error",
};

function statusClass(s: ListenStatus): string {
  if (s === "listening") return "ok";
  if (s === "kicked" || s === "error") return "bad";
  if (s === "idle") return "";
  return "warn";
}

/** iOS ignores audio.volume (hardware buttons only). Detect that. */
function canSetVolume(): boolean {
  try {
    const a = document.createElement("audio");
    a.volume = 0.5;
    return a.volume === 0.5;
  } catch {
    return false;
  }
}

export default function ListenClient() {
  const params = useSearchParams();
  const [room, setRoom] = useState(() => normalizeRoomCode(params.get("room") ?? ""));
  const [name, setName] = useState("");
  const [session, setSession] = useState<ListenerSession | null>(null);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [volumeWorks, setVolumeWorks] = useState(true);
  const audioRef = useRef<HTMLAudioElement>(null);
  const flashRef = useRef<HTMLDivElement>(null);

  const snap: ListenSnapshot | null = useSyncExternalStore(
    session ? (cb) => session.subscribe(cb) : EMPTY_UNSUB,
    () => session?.getSnapshot() ?? null,
    () => null,
  );

  useEffect(() => {
    setName(storageGet(NAME_KEY) ?? "");
    setVolumeWorks(canSetVolume());
  }, []);

  useEffect(() => () => session?.destroy(), [session]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = volume;
      audioRef.current.muted = muted;
    }
  }, [volume, muted]);

  const roomOk = isValidRoomCode(room);
  const status = snap?.status ?? "idle";
  const active = session !== null && status !== "idle" && status !== "kicked";

  /** Must run synchronously inside the tap (iOS gesture rules). */
  const onListen = () => {
    if (!roomOk || !audioRef.current) return;
    const trimmed = name.trim().slice(0, 32);
    storageSet(NAME_KEY, trimmed);
    session?.destroy();
    const s = new ListenerSession(audioRef.current, room, trimmed || "iPhone");
    s.setFlashElement(flashRef.current);
    setSession(s);
    s.start();
    // Update URL so a refresh rejoins the same room.
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("room", room);
      window.history.replaceState(null, "", url);
    } catch {
      /* ignore */
    }
  };

  const onStop = () => {
    session?.stop();
  };

  return (
    <main>
      <div ref={flashRef} className="flash" aria-hidden />
      {/* Media element, not Web Audio: the iOS silent switch doesn't mute it. */}
      <audio ref={audioRef} autoPlay playsInline />

      <h1>
        <Brand />
        <span className={`dot ${status === "listening" ? "on" : ""}`} />
      </h1>

      {!active ? (
        <section className="card stack">
          {status === "kicked" && <div className="error">{snap?.message}</div>}
          <label className="stack">
            <span className="muted small">Room code</span>
            <input
              type="text"
              className="code"
              inputMode="text"
              autoCapitalize="characters"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="ABC234"
              value={room}
              onChange={(e) => setRoom(normalizeRoomCode(e.target.value))}
            />
          </label>
          <label className="stack">
            <span className="muted small">Your name (optional)</span>
            <input
              type="text"
              autoComplete="nickname"
              placeholder="e.g. Sam"
              maxLength={32}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <button className="primary big" disabled={!roomOk} onClick={onListen}>
            Tap to listen
          </button>
          <div className="hint">Plug in your earphones, keep this page open and don&apos;t lock the phone.</div>
        </section>
      ) : (
        <>
          <section className="card stack">
            <div className={`status ${statusClass(status)}`}>{STATUS_TEXT[status]}</div>
            {snap?.message && <p className="muted">{snap.message}</p>}
            {status === "needs-tap" && (
              <button className="primary big" onClick={() => void session?.retryPlay()}>
                Tap again to play
              </button>
            )}
            {snap?.syncTest && (
              <div className="warn stack">
                <p>
                  <b>Sync test running.</b> The screen flashes on each beep. Film this phone next to the Mac to compare.
                </p>
                {snap.syncNeedsTap && (
                  <button onClick={() => void session?.retryPlay()}>Tap to enable the flash detector</button>
                )}
              </div>
            )}

            <div className="row">
              <button onClick={() => setMuted((m) => !m)} style={{ minWidth: 88 }}>
                {muted ? "Unmute" : "Mute"}
              </button>
              {volumeWorks ? (
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={volume}
                  aria-label="Volume"
                  onChange={(e) => setVolume(Number(e.target.value))}
                  style={{ flex: 1 }}
                />
              ) : (
                <span className="muted small" style={{ flex: 1 }}>
                  Use the iPhone&apos;s volume buttons.
                </span>
              )}
            </div>
          </section>

          <section className="card">
            <h2>Latency</h2>
            <div className="stats">
              <div className="stat hero">
                <div className="k">Est. latency</div>
                <div className="v">{formatMs(snap?.stats.estLatencyMs)}</div>
              </div>
              <div className="stat">
                <div className="k">RTT</div>
                <div className="v">{formatMs(snap?.stats.rttMs)}</div>
              </div>
              <div className="stat">
                <div className="k">Jitter buffer</div>
                <div className="v">{formatMs(snap?.stats.jitterBufferMs)}</div>
              </div>
              <div className="stat">
                <div className="k">Jitter</div>
                <div className="v">{formatMs(snap?.stats.jitterMs, 1)}</div>
              </div>
              <div className="stat">
                <div className="k">Lost</div>
                <div className="v">{formatNum(snap?.stats.packetsLost)}</div>
              </div>
              <div className="stat">
                <div className="k">kbps</div>
                <div className="v">{formatNum(snap?.stats.kbps)}</div>
              </div>
            </div>
            <p className="muted small" style={{ marginTop: 10 }}>
              RTT/2 + jitter buffer + one Opus frame ({snap?.settings.ptime ?? 10} ms).
            </p>
          </section>

          <div className="hint">
            Keep this page open; don&apos;t lock the phone.
            {snap && !snap.wakeLock && " (Screen wake lock unavailable: turn off Low Power Mode or set Auto‑Lock to Never.)"}
          </div>

          <button onClick={onStop}>Leave</button>
        </>
      )}

      <footer>Room {room || "—"} · peer‑to‑peer audio over your Wi‑Fi</footer>
    </main>
  );
}
