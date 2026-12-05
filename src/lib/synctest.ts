/**
 * Sync test tooling.
 *
 * Host: a generated 1 kHz beep every second, sent to listeners instead of the
 * tab audio (via sender.replaceTrack — no renegotiation) and also played on the
 * Mac, with a white screen flash on each beep.
 *
 * Listener: an analysis-only AnalyserNode (never connected to the speakers,
 * so the iOS silent switch can't matter) that flashes the screen on peaks.
 *
 * Film both screens with a phone camera at 60/120/240 fps and count frames
 * between the Mac flash and the phone flash to estimate end-to-end delay.
 */

const BEEP_HZ = 1000;
const BEEP_MS = 30;

export interface SyncTestSource {
  track: MediaStreamTrack;
  stop(): void;
}

/**
 * Start the host's beep generator.
 * `onBeep` fires (on the main thread, via rAF) when each beep starts playing.
 */
export async function startSyncSource(onBeep: () => void, playLocally: boolean): Promise<SyncTestSource> {
  const ctx = new AudioContext({ latencyHint: "interactive", sampleRate: 48000 });
  await ctx.resume();

  // One second of audio: a short windowed beep followed by silence, looped.
  const sr = ctx.sampleRate;
  const buf = ctx.createBuffer(2, sr, sr);
  const beepLen = Math.floor((sr * BEEP_MS) / 1000);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < beepLen; i++) {
      const env = Math.sin((Math.PI * i) / beepLen); // smooth on/off, no clicks
      data[i] = 0.9 * env * Math.sin((2 * Math.PI * BEEP_HZ * i) / sr);
    }
  }

  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  const dest = ctx.createMediaStreamDestination();
  src.connect(dest);
  if (playLocally) src.connect(ctx.destination);

  const startAt = ctx.currentTime + 0.1;
  src.start(startAt);

  // Flash when the audio clock crosses each whole second since start.
  // outputLatency (where supported) aligns the flash with what you *hear*.
  let lastBeep = -1;
  let raf = 0;
  const tick = () => {
    const outLat = (ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0;
    const t = ctx.currentTime - startAt - (playLocally ? outLat : 0);
    const n = Math.floor(t);
    if (t >= 0 && n !== lastBeep) {
      lastBeep = n;
      onBeep();
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  const track = dest.stream.getAudioTracks()[0];
  track.contentHint = "music";

  return {
    track,
    stop() {
      cancelAnimationFrame(raf);
      try {
        src.stop();
      } catch {
        /* not started */
      }
      track.stop();
      void ctx.close().catch(() => undefined);
    },
  };
}

export interface PeakDetector {
  stop(): void;
}

/**
 * Listener side: detect beeps in the received stream and call `onPeak`.
 * Must be created from a user gesture on iOS (AudioContext.resume()).
 * Throws if the context can't run; caller should offer a tap to retry.
 */
export async function startPeakDetector(stream: MediaStream, onPeak: () => void): Promise<PeakDetector> {
  const ctx = new AudioContext({ latencyHint: "interactive" });
  await ctx.resume();
  if (ctx.state !== "running") {
    void ctx.close();
    throw new Error("Audio analysis is blocked until you tap the screen.");
  }
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0;
  source.connect(analyser); // NOT connected to ctx.destination: analysis only.

  const data = new Float32Array(analyser.fftSize);
  let lastPeakAt = 0;
  let raf = 0;
  const tick = () => {
    analyser.getFloatTimeDomainData(data);
    let peak = 0;
    for (let i = 0; i < data.length; i++) {
      const v = Math.abs(data[i]);
      if (v > peak) peak = v;
    }
    const now = performance.now();
    if (peak > 0.25 && now - lastPeakAt > 500) {
      lastPeakAt = now;
      onPeak();
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  return {
    stop() {
      cancelAnimationFrame(raf);
      source.disconnect();
      void ctx.close().catch(() => undefined);
    },
  };
}

/** Briefly flash an overlay element white. */
export function flash(el: HTMLElement | null, ms = 120): void {
  if (!el) return;
  el.classList.add("on");
  window.setTimeout(() => el.classList.remove("on"), ms);
}
