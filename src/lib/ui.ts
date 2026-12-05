/** Small shared helpers. */

import { ROOM_ALPHABET, ROOM_LENGTH } from "./config";

export function generateRoomCode(): string {
  const bytes = new Uint32Array(ROOM_LENGTH);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => ROOM_ALPHABET[b % ROOM_ALPHABET.length]).join("");
}

/** Uppercase, strip anything not in the alphabet. */
export function normalizeRoomCode(input: string): string {
  return input
    .toUpperCase()
    .split("")
    .filter((c) => ROOM_ALPHABET.includes(c))
    .join("")
    .slice(0, ROOM_LENGTH);
}

export function isValidRoomCode(code: string): boolean {
  return code.length === ROOM_LENGTH && [...code].every((c) => ROOM_ALPHABET.includes(c));
}

/** localStorage can throw (Safari private mode, disabled storage). */
export function storageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function storageSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

export function formatMs(v: number | null | undefined, digits = 0): string {
  return v === null || v === undefined ? "—" : `${v.toFixed(digits)} ms`;
}

export function formatNum(v: number | null | undefined): string {
  return v === null || v === undefined ? "—" : String(Math.round(v));
}

/** Turn any thrown thing into a sentence a human can act on. */
export function humanError(err: unknown, context = ""): string {
  const prefix = context ? `${context}: ` : "";
  if (err instanceof DOMException || (err && typeof err === "object" && "name" in err)) {
    const e = err as { name: string; message?: string };
    switch (e.name) {
      case "NotAllowedError":
        return `${prefix}Permission was denied or the picker was cancelled.`;
      case "NotFoundError":
        return `${prefix}No capturable source was found.`;
      case "NotReadableError":
        return `${prefix}The browser couldn't read from the selected source. Try another tab.`;
      case "AbortError":
        return `${prefix}The request was aborted. Please try again.`;
      case "NotSupportedError":
        return `${prefix}This browser doesn't support this feature. Use Chrome on desktop to share.`;
      case "InvalidStateError":
        return `${prefix}The page isn't in a state that allows this (it may need a tap first).`;
    }
    if (e.message) return prefix + e.message;
  }
  if (err instanceof Error) return prefix + err.message;
  return prefix + String(err);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function isIOS(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

/**
 * Tab-audio capture via getDisplayMedia only works in Chromium browsers
 * (Chrome, Edge, Brave, Arc, Opera, Vivaldi). Firefox and its forks (Zen,
 * LibreWolf, Floorp) and Safari can share the screen but never its audio.
 */
export function detectCaptureBrowser(): { canShareTabAudio: boolean; name: string } {
  if (typeof navigator === "undefined") return { canShareTabAudio: true, name: "" };
  const ua = navigator.userAgent;
  const brands = (navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } }).userAgentData?.brands;
  if (brands?.some((b) => /Chromium|Google Chrome|Microsoft Edge/.test(b.brand))) return { canShareTabAudio: true, name: "" };
  if (/Zen\//i.test(ua)) return { canShareTabAudio: false, name: "Zen" };
  if (/Firefox\//.test(ua)) return { canShareTabAudio: false, name: "Firefox-based browsers (Firefox, Zen, …)" };
  if (/Safari\//.test(ua) && !/Chrome\/|CriOS|Edg\//.test(ua)) return { canShareTabAudio: false, name: "Safari" };
  return { canShareTabAudio: /Chrome\//.test(ua), name: "" };
}

/** Running inside the EarSync desktop app (Electron), which captures all system audio. */
export function isDesktopApp(): boolean {
  return typeof navigator !== "undefined" && /Electron\//.test(navigator.userAgent);
}

export const UNSUPPORTED_CAPTURE_MESSAGE = (name: string) =>
  `${name || "This browser"} can share your screen but not its audio, so EarSync can't capture Netflix here. ` +
  `Open this page in Google Chrome (or Edge, Brave, Arc) on your Mac and play Netflix in that browser.`;
