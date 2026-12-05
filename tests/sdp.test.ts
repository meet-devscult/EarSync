import { describe, expect, it } from "vitest";
import { findOpusPayloadType, mungeOpus, parseFmtp, preferOpus, setOpusFmtp, setPtime } from "../src/lib/sdp";

/** Trimmed but realistic Chrome audio-only offer. */
const CHROME_OFFER = [
  "v=0",
  "o=- 4611731400430051336 2 IN IP4 127.0.0.1",
  "s=-",
  "t=0 0",
  "a=group:BUNDLE 0 1",
  "a=msid-semantic: WMS",
  "m=audio 9 UDP/TLS/RTP/SAVPF 111 63 9 0 8 13 110 126",
  "c=IN IP4 0.0.0.0",
  "a=rtcp:9 IN IP4 0.0.0.0",
  "a=mid:0",
  "a=sendrecv",
  "a=rtcp-mux",
  "a=rtpmap:111 opus/48000/2",
  "a=rtcp-fb:111 transport-cc",
  "a=fmtp:111 minptime=10;useinbandfec=1",
  "a=rtpmap:63 red/48000/2",
  "a=fmtp:63 111/111",
  "a=rtpmap:9 G722/8000",
  "a=rtpmap:0 PCMU/8000",
  "a=rtpmap:8 PCMA/8000",
  "a=rtpmap:13 CN/8000",
  "a=rtpmap:110 telephone-event/48000",
  "a=rtpmap:126 telephone-event/8000",
  "a=ssrc:1 cname:abc",
  "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
  "c=IN IP4 0.0.0.0",
  "a=mid:1",
  "a=sctp-port:5000",
  "",
].join("\r\n");

/** Safari-style answer: different payload number, no fmtp line for Opus. */
const SAFARI_ANSWER = [
  "v=0",
  "o=- 1 2 IN IP4 127.0.0.1",
  "s=-",
  "t=0 0",
  "m=audio 9 UDP/TLS/RTP/SAVPF 96 0",
  "c=IN IP4 0.0.0.0",
  "a=mid:0",
  "a=recvonly",
  "a=rtpmap:96 OPUS/48000/2",
  "a=rtpmap:0 PCMU/8000",
  "",
].join("\n");

const OPTS = { ptime: 10, bitrate: 128000, fec: true, stereo: true };

const audioSection = (sdp: string) => {
  const lines = sdp.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith("m=audio"));
  let end = lines.findIndex((l, i) => i > start && l.startsWith("m="));
  if (end < 0) end = lines.length;
  return lines.slice(start, end);
};

describe("findOpusPayloadType", () => {
  it("finds Chrome's opus PT", () => expect(findOpusPayloadType(CHROME_OFFER)).toBe("111"));
  it("is case-insensitive (Safari)", () => expect(findOpusPayloadType(SAFARI_ANSWER)).toBe("96"));
  it("returns null without opus", () => expect(findOpusPayloadType("v=0\r\nm=audio 9 RTP/AVP 0\r\n")).toBeNull());
});

describe("parseFmtp", () => {
  it("parses key=value pairs and bare flags", () => {
    const m = parseFmtp("minptime=10; useinbandfec=1;flag");
    expect(m.get("minptime")).toBe("10");
    expect(m.get("useinbandfec")).toBe("1");
    expect(m.get("flag")).toBe("");
  });
});

describe("setOpusFmtp", () => {
  it("merges into the existing fmtp line without duplicating keys", () => {
    const out = setOpusFmtp(CHROME_OFFER, { minptime: 10, stereo: 1 });
    const fmtp = out.split("\r\n").filter((l) => l.startsWith("a=fmtp:111 "));
    expect(fmtp).toHaveLength(1);
    expect(fmtp[0]).toBe("a=fmtp:111 minptime=10;useinbandfec=1;stereo=1");
  });

  it("creates an fmtp line right after rtpmap when missing", () => {
    const out = setOpusFmtp(SAFARI_ANSWER, { stereo: 1 });
    const lines = out.split("\r\n");
    const i = lines.indexOf("a=rtpmap:96 OPUS/48000/2");
    expect(lines[i + 1]).toBe("a=fmtp:96 stereo=1");
  });

  it("overwrites values", () => {
    const out = setOpusFmtp(CHROME_OFFER, { useinbandfec: 0 });
    expect(out).toContain("a=fmtp:111 minptime=10;useinbandfec=0");
  });
});

describe("setPtime", () => {
  it("adds ptime/maxptime to the audio section only", () => {
    const out = setPtime(CHROME_OFFER, 10);
    const audio = audioSection(out);
    expect(audio).toContain("a=ptime:10");
    expect(audio).toContain("a=maxptime:20");
    const appIdx = out.indexOf("m=application");
    expect(out.indexOf("a=ptime:10")).toBeLessThan(appIdx);
  });

  it("replaces an existing ptime instead of adding another", () => {
    const once = setPtime(CHROME_OFFER, 20);
    const twice = setPtime(once, 10);
    expect(twice.match(/a=ptime:/g)).toHaveLength(1);
    expect(twice).toContain("a=ptime:10");
  });
});

describe("preferOpus", () => {
  it("keeps only opus on the m=audio line", () => {
    const out = preferOpus(CHROME_OFFER);
    expect(out).toContain("m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n");
  });

  it("drops rtpmap/fmtp lines of removed codecs", () => {
    const out = preferOpus(CHROME_OFFER);
    for (const gone of ["red/48000", "G722", "PCMU", "PCMA", "CN/8000", "telephone-event", "a=fmtp:63"]) {
      expect(out).not.toContain(gone);
    }
    expect(out).toContain("a=rtpmap:111 opus/48000/2");
    expect(out).toContain("a=rtcp-fb:111 transport-cc");
  });

  it("leaves non-audio sections untouched", () => {
    const out = preferOpus(CHROME_OFFER);
    expect(out).toContain("m=application 9 UDP/DTLS/SCTP webrtc-datachannel");
    expect(out).toContain("a=sctp-port:5000");
    expect(out).toContain("a=ssrc:1 cname:abc");
  });

  it("returns SDP unchanged when there's no opus", () => {
    const sdp = "v=0\r\nm=audio 9 RTP/AVP 0\r\na=rtpmap:0 PCMU/8000\r\n";
    expect(preferOpus(sdp)).toBe(sdp);
  });
});

describe("mungeOpus", () => {
  it("applies the full low-latency profile", () => {
    const out = mungeOpus(CHROME_OFFER, OPTS);
    const fmtp = parseFmtp(out.match(/a=fmtp:111 (.*)\r\n/)![1]);
    expect(Object.fromEntries(fmtp)).toMatchObject({
      minptime: "10",
      ptime: "10",
      useinbandfec: "1",
      usedtx: "0",
      stereo: "1",
      "sprop-stereo": "1",
      maxaveragebitrate: "128000",
    });
    expect(out).toContain("a=ptime:10");
    expect(out).toContain("m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n");
  });

  it("respects options (20 ms, FEC off, 64k)", () => {
    const out = mungeOpus(CHROME_OFFER, { ptime: 20, bitrate: 64000, fec: false, stereo: true });
    expect(out).toMatch(/a=fmtp:111 .*useinbandfec=0/);
    expect(out).toMatch(/maxaveragebitrate=64000/);
    expect(out).toContain("a=ptime:20");
  });

  it("is idempotent", () => {
    const once = mungeOpus(CHROME_OFFER, OPTS);
    expect(mungeOpus(once, OPTS)).toBe(once);
  });

  it("works on a Safari answer and normalizes to CRLF", () => {
    const out = mungeOpus(SAFARI_ANSWER, OPTS);
    expect(out).toContain("m=audio 9 UDP/TLS/RTP/SAVPF 96\r\n");
    expect(out).toMatch(/a=fmtp:96 .*stereo=1/);
    expect(out).not.toMatch(/[^\r]\n/);
    expect(out.endsWith("\r\n")).toBe(true);
  });

  it("passes SDP without audio through untouched", () => {
    const sdp = "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=mid:0\r\n";
    expect(mungeOpus(sdp, OPTS)).toBe(sdp);
  });
});
