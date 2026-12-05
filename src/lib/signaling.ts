/**
 * Signaling — the ONLY module that knows about PeerJS.
 *
 * Everything else talks to the small interfaces below, so swapping the free
 * PeerJS cloud for a self-hosted PeerServer (or something else entirely)
 * means editing this file + PEER_SERVER in config.ts.
 *
 * PeerJS is imported dynamically: it touches `window` at import time, which
 * would break Next.js static prerendering.
 */

import type { DataConnection, MediaConnection, Peer as PeerType, PeerError } from "peerjs";
import { HOST_ID_PREFIX, ICE_SERVERS, PEER_SERVER, type AudioSettings } from "./config";
import type { LinkStats } from "./stats";

/* ------------------------------------------------------------------ */
/* Messages on the data channel                                        */
/* ------------------------------------------------------------------ */

export type Message =
  /** listener → host: "I'm here, please call me". */
  | { type: "hello"; name: string }
  /** listener → host: receiver-side stats, so the host sees true latency. */
  | { type: "stats"; stats: LinkStats }
  /** host → listener: current audio settings (listener munges its answer to match). */
  | { type: "settings"; settings: AudioSettings }
  /** host → listener: sync test on/off. */
  | { type: "synctest"; on: boolean }
  /** host → listener: host stopped sharing (stay connected, wait). */
  | { type: "ended" }
  /** host → listener: host started sharing again — say hello to get a call. */
  | { type: "sharing" }
  /** host → listener: you were removed. */
  | { type: "kick" };

export type SignalingErrorKind =
  | "id-taken" // our requested id is in use (room code collision / old tab still open)
  | "peer-unavailable" // the peer we tried to reach doesn't exist (host not up yet)
  | "network" // can't reach the signaling server
  | "browser-incompatible"
  | "other";

export class SignalingError extends Error {
  constructor(
    public kind: SignalingErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "SignalingError";
  }
}

function mapError(err: PeerError<string> | Error): SignalingError {
  const type = (err as { type?: string }).type;
  switch (type) {
    case "unavailable-id":
      return new SignalingError("id-taken", "That room code is already in use.");
    case "peer-unavailable":
      return new SignalingError("peer-unavailable", "The host isn't online for this room (yet).");
    case "network":
    case "server-error":
    case "socket-error":
    case "socket-closed":
    case "disconnected":
      return new SignalingError("network", "Can't reach the signaling server. Check your internet connection.");
    case "browser-incompatible":
      return new SignalingError("browser-incompatible", "This browser doesn't support WebRTC.");
    default:
      return new SignalingError("other", err.message || "Unknown signaling error.");
  }
}

/* ------------------------------------------------------------------ */
/* Public interfaces                                                   */
/* ------------------------------------------------------------------ */

/** A reliable message channel to one remote peer. */
export interface Link {
  readonly remoteId: string;
  send(msg: Message): void;
  close(): void;
  onMessage(cb: (msg: Message) => void): void;
  onClose(cb: () => void): void;
}

/** An audio call to/from one remote peer. */
export interface MediaLink {
  readonly remoteId: string;
  /** Underlying RTCPeerConnection (available right after call()/answer()). */
  readonly pc: RTCPeerConnection | undefined;
  close(): void;
  onStream(cb: (stream: MediaStream) => void): void;
  onClose(cb: () => void): void;
  onError(cb: (err: SignalingError) => void): void;
}

export interface IncomingCall {
  readonly remoteId: string;
  /** Answer receive-only (no local stream). `sdpTransform` munges our answer. */
  answer(sdpTransform: (sdp: string) => string): MediaLink;
  reject(): void;
}

export interface SignalingPeer {
  readonly id: string;
  /** Incoming data links (host side). */
  onLink(cb: (link: Link) => void): void;
  /** Incoming calls (listener side). */
  onCall(cb: (call: IncomingCall) => void): void;
  /** Open a data link; rejects with SignalingError("peer-unavailable") if nobody's there. */
  connect(remoteId: string, timeoutMs?: number): Promise<Link>;
  /** Call a peer with a stream. `sdpTransform` munges our offer. */
  call(remoteId: string, stream: MediaStream, sdpTransform: (sdp: string) => string): MediaLink;
  /** Lost the signaling server (existing P2P links keep working). */
  onDisconnected(cb: () => void): void;
  /** Registered with the signaling server again after reconnect(). */
  onReconnected(cb: () => void): void;
  onError(cb: (err: SignalingError) => void): void;
  /** Try to re-register with the signaling server after a disconnect. */
  reconnect(): void;
  readonly destroyed: boolean;
  destroy(): void;
}

export const hostIdForRoom = (room: string): string => `${HOST_ID_PREFIX}${room}`;

/* ------------------------------------------------------------------ */
/* PeerJS implementation                                               */
/* ------------------------------------------------------------------ */

function wrapData(conn: DataConnection): Link {
  return {
    remoteId: conn.peer,
    send(msg) {
      try {
        if (conn.open) void conn.send(msg);
      } catch (e) {
        console.warn("[signaling] send failed", e);
      }
    },
    close() {
      try {
        conn.close();
      } catch {
        /* already closed */
      }
    },
    onMessage(cb) {
      conn.on("data", (d) => {
        if (d && typeof d === "object" && "type" in d) cb(d as Message);
      });
    },
    onClose(cb) {
      conn.on("close", cb);
      conn.on("error", () => cb());
    },
  };
}

function wrapMedia(call: MediaConnection): MediaLink {
  return {
    remoteId: call.peer,
    get pc() {
      return call.peerConnection ?? undefined;
    },
    close() {
      try {
        call.close();
      } catch {
        /* already closed */
      }
    },
    onStream(cb) {
      call.on("stream", cb);
    },
    onClose(cb) {
      call.on("close", cb);
    },
    onError(cb) {
      call.on("error", (e) => cb(mapError(e)));
    },
  };
}

/**
 * Create a peer registered with the signaling server.
 * `id` undefined = server assigns a random id (listeners).
 * Resolves once registered; rejects with SignalingError.
 */
export async function createPeer(id?: string): Promise<SignalingPeer> {
  const { Peer } = await import("peerjs");

  const peer: PeerType = new Peer(id as string, {
    ...PEER_SERVER,
    config: { iceServers: ICE_SERVERS },
    debug: 1, // errors only
  });

  // Errors on the peer that belong to a pending connect() (peer-unavailable)
  // are routed to that promise instead of the generic error handler.
  const pendingConnects = new Map<string, (err: SignalingError) => void>();
  const errorHandlers: ((e: SignalingError) => void)[] = [];

  peer.on("error", (err) => {
    const mapped = mapError(err);
    if (mapped.kind === "peer-unavailable") {
      for (const [remote, reject] of pendingConnects) {
        if (err.message.includes(remote)) {
          reject(mapped);
          pendingConnects.delete(remote);
          return;
        }
      }
    }
    errorHandlers.forEach((h) => h(mapped));
  });

  await new Promise<void>((resolve, reject) => {
    const onOpen = () => {
      peer.off("error", onErr);
      resolve();
    };
    const onErr = (err: PeerError<string>) => {
      peer.off("open", onOpen);
      try {
        peer.destroy();
      } catch {
        /* ignore */
      }
      reject(mapError(err));
    };
    peer.once("open", onOpen);
    peer.once("error", onErr);
  });

  const api: SignalingPeer = {
    get id() {
      return peer.id;
    },
    get destroyed() {
      return peer.destroyed;
    },
    onLink(cb) {
      peer.on("connection", (conn) => {
        conn.on("open", () => cb(wrapData(conn)));
      });
    },
    onCall(cb) {
      peer.on("call", (call) => {
        cb({
          remoteId: call.peer,
          answer(sdpTransform) {
            call.answer(undefined, { sdpTransform });
            return wrapMedia(call);
          },
          reject() {
            call.close();
          },
        });
      });
    },
    connect(remoteId, timeoutMs = 10000) {
      return new Promise<Link>((resolve, reject) => {
        let settled = false;
        const conn = peer.connect(remoteId, { reliable: true, serialization: "json" });
        const finish = (err?: SignalingError) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          pendingConnects.delete(remoteId);
          if (err) {
            try {
              conn.close();
            } catch {
              /* ignore */
            }
            reject(err);
          } else resolve(wrapData(conn));
        };
        const timer = setTimeout(
          () => finish(new SignalingError("peer-unavailable", "Timed out reaching the host.")),
          timeoutMs,
        );
        pendingConnects.set(remoteId, (e) => finish(e));
        conn.on("open", () => finish());
        conn.on("error", (e) => finish(mapError(e)));
      });
    },
    call(remoteId, stream, sdpTransform) {
      return wrapMedia(peer.call(remoteId, stream, { sdpTransform }));
    },
    onDisconnected(cb) {
      peer.on("disconnected", cb);
    },
    onReconnected(cb) {
      // PeerJS re-emits "open" when the server accepts us again.
      peer.on("open", () => cb());
    },
    onError(cb) {
      errorHandlers.push(cb);
    },
    reconnect() {
      if (!peer.destroyed && peer.disconnected) peer.reconnect();
    },
    destroy() {
      pendingConnects.clear();
      try {
        peer.destroy();
      } catch {
        /* ignore */
      }
    },
  };
  return api;
}
