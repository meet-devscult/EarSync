/**
 * RTCPeerConnection.getStats() → latency numbers.
 *
 * Estimated one-way latency (listener side, the most accurate view we have):
 *   RTT/2 (network) + jitter buffer delay per sample + one Opus frame (ptime)
 * It excludes Chrome's capture pipeline and the phone's output latency
 * (~10–20 ms on wired earphones), so real-world latency is a bit higher.
 */

export interface LinkStats {
  /** Round-trip time in ms (ICE candidate pair or RTCP). */
  rttMs: number | null;
  /** Interarrival jitter in ms. */
  jitterMs: number | null;
  packetsLost: number | null;
  /** Average jitter buffer delay in ms (receiver only). */
  jitterBufferMs: number | null;
  /** Estimated one-way latency in ms. */
  estLatencyMs: number | null;
  /** Audio bitrate in kbps since last sample. */
  kbps: number | null;
}

export interface StatsCursor {
  bytes: number;
  timestamp: number;
  jbDelay: number;
  jbEmitted: number;
}

type AnyStats = Record<string, unknown> & { type: string; timestamp: number };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * Collect stats. `role` decides which reports matter:
 *  - "send"  (host):     outbound-rtp + remote-inbound-rtp
 *  - "recv"  (listener): inbound-rtp
 * Pass back the returned cursor next time to compute deltas (bitrate,
 * jitter buffer delay over the last interval rather than since call start).
 */
export async function collectStats(
  pc: RTCPeerConnection,
  role: "send" | "recv",
  ptimeMs: number,
  prev?: StatsCursor,
): Promise<{ stats: LinkStats; cursor: StatsCursor }> {
  const report = await pc.getStats();
  let rttMs: number | null = null;
  let jitterMs: number | null = null;
  let packetsLost: number | null = null;
  let jitterBufferMs: number | null = null;
  let bytes = 0;
  let timestamp = 0;
  let jbDelay = 0;
  let jbEmitted = 0;

  report.forEach((raw) => {
    const s = raw as AnyStats;
    if (s.type === "candidate-pair" && (s.nominated || s.selected) && s.state === "succeeded") {
      const r = num(s.currentRoundTripTime);
      if (r !== null) rttMs = r * 1000;
    }
    if (s.kind !== "audio" && s.mediaType !== "audio") return;
    if (role === "send") {
      if (s.type === "outbound-rtp") {
        bytes = num(s.bytesSent) ?? 0;
        timestamp = s.timestamp;
      } else if (s.type === "remote-inbound-rtp") {
        const j = num(s.jitter);
        if (j !== null) jitterMs = j * 1000;
        packetsLost = num(s.packetsLost);
        const r = num(s.roundTripTime);
        if (rttMs === null && r !== null) rttMs = r * 1000;
      }
    } else if (s.type === "inbound-rtp") {
      bytes = num(s.bytesReceived) ?? 0;
      timestamp = s.timestamp;
      const j = num(s.jitter);
      if (j !== null) jitterMs = j * 1000;
      packetsLost = num(s.packetsLost);
      jbDelay = num(s.jitterBufferDelay) ?? 0;
      jbEmitted = num(s.jitterBufferEmittedCount) ?? 0;
    }
  });

  // Jitter buffer delay: use the delta since the last sample if we have one,
  // so the number reflects *now*, not the average since connect.
  if (role === "recv") {
    const dEmitted = prev ? jbEmitted - prev.jbEmitted : jbEmitted;
    const dDelay = prev ? jbDelay - prev.jbDelay : jbDelay;
    if (dEmitted > 0) jitterBufferMs = (dDelay / dEmitted) * 1000;
    else if (jbEmitted > 0) jitterBufferMs = (jbDelay / jbEmitted) * 1000;
  }

  let kbps: number | null = null;
  if (prev && timestamp > prev.timestamp && bytes >= prev.bytes) {
    kbps = ((bytes - prev.bytes) * 8) / (timestamp - prev.timestamp); // bits/ms = kbps
  }

  const estLatencyMs = estimateLatency(rttMs, jitterBufferMs, ptimeMs);

  return {
    stats: { rttMs, jitterMs, packetsLost, jitterBufferMs, estLatencyMs, kbps },
    cursor: { bytes, timestamp, jbDelay, jbEmitted },
  };
}

/** RTT/2 + jitter buffer + one frame. Null if we know nothing about the network yet. */
export function estimateLatency(rttMs: number | null, jitterBufferMs: number | null, ptimeMs: number): number | null {
  if (rttMs === null && jitterBufferMs === null) return null;
  return (rttMs ?? 0) / 2 + (jitterBufferMs ?? 0) + ptimeMs;
}

export const EMPTY_STATS: LinkStats = {
  rttMs: null,
  jitterMs: null,
  packetsLost: null,
  jitterBufferMs: null,
  estLatencyMs: null,
  kbps: null,
};
