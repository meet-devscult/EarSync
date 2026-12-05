"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import QRCode from "qrcode";
import { HostSession, settingsLabel, type HostSnapshot, type ListenerInfo } from "@/lib/host-session";
import type { AudioSettings } from "@/lib/config";
import { flash } from "@/lib/synctest";
import { Brand } from "./Brand";
import { DesktopAppCard } from "./DesktopAppCard";
import { copyText, detectCaptureBrowser, formatMs, isDesktopApp, isIOS, formatNum, UNSUPPORTED_CAPTURE_MESSAGE } from "@/lib/ui";

const EMPTY_UNSUB = () => () => undefined;

function useHost(session: HostSession | null): HostSnapshot | null {
  return useSyncExternalStore(
    session ? (cb) => session.subscribe(cb) : EMPTY_UNSUB,
    () => session?.getSnapshot() ?? null,
    () => null,
  );
}

export default function HostPage() {
  const [session, setSession] = useState<HostSession | null>(null);
  const snap = useHost(session);
  const [playOnMac, setPlayOnMac] = useState(true);
  const [debug, setDebug] = useState(false);
  const [copied, setCopied] = useState(false);
  const [listenUrl, setListenUrl] = useState("");
  const [unsupported, setUnsupported] = useState<string | null>(null);
  const [desktop, setDesktop] = useState(false);
  const [phone, setPhone] = useState(false);
  const qrRef = useRef<HTMLCanvasElement>(null);
  const flashRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDebug(new URLSearchParams(window.location.search).get("debug") === "1");
    setDesktop(isDesktopApp());
    setPhone(isIOS() || /Android/i.test(navigator.userAgent));
    const browser = detectCaptureBrowser();
    if (!browser.canShareTabAudio) setUnsupported(UNSUPPORTED_CAPTURE_MESSAGE(browser.name));
    const s = new HostSession();
    s.onFlash(() => flash(flashRef.current));
    setSession(s);
    void s.init();
    const onUnload = () => s.destroy();
    window.addEventListener("pagehide", onUnload);
    return () => {
      window.removeEventListener("pagehide", onUnload);
      s.destroy();
    };
  }, []);

  const room = snap?.room ?? null;
  useEffect(() => {
    if (!room) return;
    // The desktop app loads localhost and passes the Mac's Wi‑Fi address so phones can reach it.
    const origin = new URLSearchParams(window.location.search).get("listenOrigin") ?? window.location.origin;
    const url = `${origin}/listen?room=${room}`;
    setListenUrl(url);
    if (qrRef.current) {
      QRCode.toCanvas(qrRef.current, url, { width: 168, margin: 1, errorCorrectionLevel: "M" }).catch((e: unknown) =>
        console.warn("QR render failed", e),
      );
    }
  }, [room]);

  if (!session || !snap) {
    return (
      <main>
        <h1>
          <Brand />
        </h1>
        <p className="muted">Loading…</p>
      </main>
    );
  }

  const sharing = snap.phase === "sharing";

  const onCopy = async () => {
    const ok = await copyText(listenUrl);
    setCopied(ok);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <main>
      <div ref={flashRef} className="flash" aria-hidden />
      <h1>
        <Brand />
        <span className={`dot ${sharing ? "on" : ""}`} />
        <span className="spacer" />
        <span className={`pill ${snap.signalingOnline ? "ok" : "warn"}`}>
          {snap.signalingOnline ? "online" : "connecting…"}
        </span>
      </h1>
      <p className="muted">
        {desktop
          ? "Stream everything this computer plays to iPhones on the same Wi‑Fi, live."
          : "Share a Chrome tab's audio to iPhones on the same Wi‑Fi, live."}
      </p>

      {/* ---------- share controls ---------- */}
      <section className="card stack">
        {unsupported && !sharing && (
          <div className="warn">
            <b>Audio sharing isn&apos;t available in this browser.</b> {unsupported} Or{" "}
            <a href="#mac-app">download the Mac app</a>, which works with any browser. The Sync test below still works
            here.
          </div>
        )}

        {!sharing && !unsupported && desktop && (
          <div className="hint">
            Captures <b>all sound</b> from this computer: play from Safari, Spotify or any app. Notification sounds are
            sent too. The first time, macOS asks for permission to record audio.
          </div>
        )}

        {!sharing && !unsupported && !desktop && (
          <div className="hint">
            Pick the <b>Chrome Tab</b> with Netflix and make sure <b>&ldquo;Also share tab audio&rdquo;</b> is ON.
          </div>
        )}

        {snap.error && snap.error !== unsupported && <div className="error">{snap.error}</div>}

        {snap.noAudio && (
          <div className="error stack">
            <p>
              <b>No audio was shared.</b> In Chrome&apos;s picker, choose the <b>Chrome Tab</b> tab (not Window or Entire
              Screen) and switch on <b>&ldquo;Also share tab audio&rdquo;</b> at the bottom.
            </p>
            <div>
              <button className="primary" onClick={() => void session.startSharing(playOnMac)}>
                Try again
              </button>
            </div>
          </div>
        )}

        {!sharing && (
          <button
            className="primary big"
            disabled={snap.phase === "picking" || !snap.room}
            onClick={() => void session.startSharing(playOnMac)}
          >
            {snap.phase === "picking" ? "Waiting for the picker…" : "Start sharing"}
          </button>
        )}
        <div className="row">
          {sharing && (
            <button className="danger" onClick={() => session.stopSharing()}>
              Stop sharing
            </button>
          )}
          <button disabled={!snap.room} onClick={() => void session.toggleSyncTest(true)}>
            {snap.syncTest ? "Stop sync test" : "Sync test"}
          </button>
          <span className="muted small">
            {snap.syncTest
              ? "Sending a beep + flash every second instead of tab audio."
              : sharing
                ? desktop
                  ? "Streaming system audio."
                  : "Streaming tab audio."
                : "Sync test works without sharing too: beep every second to measure delay."}
          </span>
        </div>

        {!desktop && (
          <label className="check">
            <input
              type="checkbox"
              checked={playOnMac}
              onChange={(e) => setPlayOnMac(e.target.checked)}
            />
            <span>
              Also play on Mac speakers
              <br />
              <span className="muted small">
                Changing this only takes effect the next time you start sharing{sharing ? " (stop and share again)" : ""}.
              </span>
            </span>
          </label>
        )}
      </section>

      {/* ---------- room ---------- */}
      <section className="card">
        <h2>Join on iPhone</h2>
        {room ? (
          <div className="room">
            <canvas ref={qrRef} width={168} height={168} aria-label="QR code to join" />
            <div className="stack">
              <div className="code">{room}</div>
              <div className="link">{listenUrl}</div>
              <div className="row">
                <button className="tiny" onClick={() => void onCopy()}>
                  {copied ? "Copied!" : "Copy link"}
                </button>
              </div>
              <p className="muted small">Phones must be on the same Wi‑Fi. Scan, then tap &ldquo;Tap to listen&rdquo;.</p>
            </div>
          </div>
        ) : (
          <p className="muted">Getting a room code…</p>
        )}
      </section>

      {/* ---------- listeners ---------- */}
      <section className="card">
        <h2>Listeners ({snap.listeners.length})</h2>
        {snap.listeners.length === 0 ? (
          <p className="muted">Nobody yet. Scan the QR code on a phone.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>State</th>
                  <th>RTT</th>
                  <th>Jitter</th>
                  <th>Lost</th>
                  <th>Buffer</th>
                  <th>Est. latency</th>
                  <th>kbps</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {snap.listeners.map((l) => (
                  <ListenerRow key={l.id} l={l} onKick={() => session.kick(l.id)} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small" style={{ marginTop: 10 }}>
          Est. latency = RTT/2 + phone jitter buffer + one Opus frame (reported by each phone). Add ~10–20 ms for the
          iPhone&apos;s audio output.
        </p>
      </section>

      {!desktop && !phone && (
        <div id="mac-app">
          <DesktopAppCard />
        </div>
      )}

      {debug && <DebugPanel snap={snap} onChange={(s) => session.setSettings(s)} />}

      <footer>
        Peer‑to‑peer over WebRTC · signaling via PeerJS · nothing is recorded or stored.
        {!debug && (
          <>
            {" "}
            · <a href="?debug=1">debug</a>
          </>
        )}
      </footer>
    </main>
  );
}

function stateClass(state: ListenerInfo["state"]): string {
  if (state === "connected") return "ok";
  if (state === "failed") return "bad";
  return "warn";
}

function ListenerRow({ l, onKick }: { l: ListenerInfo; onKick: () => void }) {
  const r = l.recv;
  return (
    <tr>
      <td>{l.name}</td>
      <td>
        <span className={`pill ${stateClass(l.state)}`}>{l.state}</span>
      </td>
      <td>{formatMs(l.send.rttMs ?? r?.rttMs)}</td>
      <td>{formatMs(r?.jitterMs ?? l.send.jitterMs, 1)}</td>
      <td>{formatNum(r?.packetsLost ?? l.send.packetsLost)}</td>
      <td>{formatMs(r?.jitterBufferMs)}</td>
      <td>
        <b>{formatMs(r?.estLatencyMs ?? l.send.estLatencyMs)}</b>
      </td>
      <td>{formatNum(l.send.kbps)}</td>
      <td>
        <button className="tiny danger" onClick={onKick}>
          Kick
        </button>
      </td>
    </tr>
  );
}

function DebugPanel({ snap, onChange }: { snap: HostSnapshot; onChange: (s: AudioSettings) => void }) {
  const s = snap.settings;
  return (
    <section className="card debug stack">
      <h2>Debug · A/B latency</h2>
      <p className="muted small">
        Changing a setting re-calls every listener (PeerJS can&apos;t renegotiate in place), so audio drops for ~1 s.
      </p>
      <div className="row">
        <label>
          ptime{" "}
          <select
            value={s.ptime}
            onChange={(e) => onChange({ ...s, ptime: Number(e.target.value) as AudioSettings["ptime"] })}
          >
            <option value={10}>10 ms</option>
            <option value={20}>20 ms</option>
          </select>
        </label>
        <label>
          bitrate{" "}
          <select
            value={s.bitrate}
            onChange={(e) => onChange({ ...s, bitrate: Number(e.target.value) as AudioSettings["bitrate"] })}
          >
            <option value={64000}>64k</option>
            <option value={128000}>128k</option>
            <option value={192000}>192k</option>
          </select>
        </label>
        <label>
          FEC{" "}
          <select value={s.fec ? "on" : "off"} onChange={(e) => onChange({ ...s, fec: e.target.value === "on" })}>
            <option value="on">on</option>
            <option value="off">off</option>
          </select>
        </label>
      </div>
      <p className="small">
        Current: <b>{settingsLabel(s)}</b>
      </p>
      {snap.log.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Settings</th>
              <th>Samples</th>
              <th>Avg est. latency</th>
            </tr>
          </thead>
          <tbody>
            {snap.log.map((e) => (
              <tr key={e.label}>
                <td>{e.label}</td>
                <td>{e.samples}</td>
                <td>{formatMs(e.avgMs, 1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
