/**
 * All tunables in one place.
 *
 * ICE: same-LAN P2P only needs STUN. Add a TURN server here if you ever need
 * to reach phones on mobile data / another network.
 */
export const ICE_SERVERS: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }];

/**
 * PeerJS signaling server. `undefined` host = the free public PeerJS cloud
 * (0.peerjs.com). To self-host, run `npx peerjs --port 9000` and set e.g.
 * { host: "peer.example.com", port: 443, path: "/", secure: true }.
 */
export const PEER_SERVER: { host?: string; port?: number; path?: string; secure?: boolean } = {};

/** Prefix for the host's PeerJS id: `syncear-<ROOM>`. */
export const HOST_ID_PREFIX = "syncear-";

/** Room codes: 6 chars, uppercase, no ambiguous characters (0/O, 1/I/L). */
export const ROOM_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const ROOM_LENGTH = 6;

export interface AudioSettings {
  /** Opus frame size in ms. 10 = lower latency, 20 = default WebRTC. */
  ptime: 10 | 20;
  /** Max Opus bitrate in bits/s. */
  bitrate: 64000 | 128000 | 192000;
  /** Opus in-band forward error correction. */
  fec: boolean;
}

export const DEFAULT_SETTINGS: AudioSettings = { ptime: 10, bitrate: 128000, fec: true };

/** Stats refresh interval. */
export const STATS_INTERVAL_MS = 1000;

/** Listener reconnect backoff. */
export const RECONNECT_MIN_MS = 1000;
export const RECONNECT_MAX_MS = 10000;
