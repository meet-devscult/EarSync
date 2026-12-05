/**
 * Opus SDP munging — pure string functions, no DOM, unit-tested.
 *
 * Who reads what: fmtp parameters in an SDP describe what the *author* of that
 * SDP wants to *receive*. So the listener's ANSWER is what really tells the
 * Mac's Opus encoder to use stereo / 128k / FEC / 10 ms frames. We munge both
 * the host's offer and the listener's answer so both sides agree.
 */

export interface OpusOptions {
  ptime: number;
  bitrate: number;
  fec: boolean;
  stereo: boolean;
}

const EOL = "\r\n";

function splitLines(sdp: string): string[] {
  return sdp.split(/\r?\n/).filter((l, i, arr) => !(l === "" && i === arr.length - 1));
}

function joinLines(lines: string[]): string {
  return lines.join(EOL) + EOL;
}

/** Index range [start, end) of the first `m=audio` section, or null. */
function audioSection(lines: string[]): [number, number] | null {
  const start = lines.findIndex((l) => l.startsWith("m=audio"));
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && l.startsWith("m="));
  if (end < 0) end = lines.length;
  return [start, end];
}

/** Payload type number of Opus (`a=rtpmap:<pt> opus/48000/2`), or null. */
export function findOpusPayloadType(sdp: string): string | null {
  const m = sdp.match(/a=rtpmap:(\d+) opus\/48000/i);
  return m ? m[1] : null;
}

/** Parse "a=b;c=d" → Map, preserving order. */
export function parseFmtp(params: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of params.split(";")) {
    const p = part.trim();
    if (!p) continue;
    const eq = p.indexOf("=");
    if (eq < 0) map.set(p, "");
    else map.set(p.slice(0, eq).trim(), p.slice(eq + 1).trim());
  }
  return map;
}

export function serializeFmtp(map: Map<string, string>): string {
  return [...map].map(([k, v]) => (v === "" ? k : `${k}=${v}`)).join(";");
}

/**
 * Merge `params` into Opus's `a=fmtp` line (creating it if missing).
 * Existing keys are overwritten, never duplicated.
 */
export function setOpusFmtp(sdp: string, params: Record<string, string | number>): string {
  const pt = findOpusPayloadType(sdp);
  if (!pt) return sdp;
  const lines = splitLines(sdp);
  const prefix = `a=fmtp:${pt} `;
  const idx = lines.findIndex((l) => l.startsWith(prefix));
  const map = idx >= 0 ? parseFmtp(lines[idx].slice(prefix.length)) : new Map<string, string>();
  for (const [k, v] of Object.entries(params)) map.set(k, String(v));
  const line = prefix + serializeFmtp(map);
  if (idx >= 0) {
    lines[idx] = line;
  } else {
    const rtpmap = lines.findIndex((l) => l.startsWith(`a=rtpmap:${pt} `));
    lines.splice(rtpmap + 1, 0, line);
  }
  return joinLines(lines);
}

/** Set `a=ptime` / `a=maxptime` in the audio section (replace or add). */
export function setPtime(sdp: string, ptime: number): string {
  const lines = splitLines(sdp);
  const sec = audioSection(lines);
  if (!sec) return sdp;
  const [start, end] = sec;
  const body = lines
    .slice(start + 1, end)
    .filter((l) => !l.startsWith("a=ptime:") && !l.startsWith("a=maxptime:"));
  const out = [...lines.slice(0, start + 1), ...body, `a=ptime:${ptime}`, `a=maxptime:${Math.max(ptime, 20)}`, ...lines.slice(end)];
  return joinLines(out);
}

/**
 * Keep only Opus in the audio m-line (drops PCMU/PCMA/G722/CN/red/
 * telephone-event…), removing the dropped codecs' rtpmap/fmtp/rtcp-fb lines.
 * Must keep Opus itself; if Opus is absent the SDP is returned unchanged.
 */
export function preferOpus(sdp: string): string {
  const pt = findOpusPayloadType(sdp);
  if (!pt) return sdp;
  const lines = splitLines(sdp);
  const sec = audioSection(lines);
  if (!sec) return sdp;
  const [start, end] = sec;
  const mParts = lines[start].split(" ");
  // m=audio <port> <proto> <pt> <pt> ...
  const header = mParts.slice(0, 3);
  const pts = mParts.slice(3);
  const drop = new Set(pts.filter((p) => p !== pt));
  if (drop.size === 0) return sdp;
  const ptLine = /^a=(rtpmap|fmtp|rtcp-fb):(\d+)[ ]/;
  const body = lines.slice(start + 1, end).filter((l) => {
    const m = l.match(ptLine);
    return !(m && drop.has(m[2]));
  });
  const out = [...lines.slice(0, start), [...header, pt].join(" "), ...body, ...lines.slice(end)];
  return joinLines(out);
}

/** Everything at once: the low-latency Opus profile. Idempotent. */
export function mungeOpus(sdp: string, opts: OpusOptions): string {
  let s = preferOpus(sdp);
  s = setOpusFmtp(s, {
    minptime: opts.ptime,
    ptime: opts.ptime,
    useinbandfec: opts.fec ? 1 : 0,
    usedtx: 0,
    stereo: opts.stereo ? 1 : 0,
    "sprop-stereo": opts.stereo ? 1 : 0,
    maxaveragebitrate: opts.bitrate,
    maxplaybackrate: 48000,
  });
  s = setPtime(s, opts.ptime);
  return s;
}
