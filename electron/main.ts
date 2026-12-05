/**
 * EarSync desktop host (experimental spike).
 *
 * Loads the normal host page and answers its getDisplayMedia() call with the
 * whole screen + system-audio loopback, so whatever the computer plays
 * (Safari, Spotify, games…) streams to the phones. No picker is shown.
 *
 * macOS 14.2+: Chromium captures system audio through a CoreAudio tap. The
 * first share triggers macOS's audio-capture / screen-recording permission.
 */

import { app, BrowserWindow, desktopCapturer, session, shell } from "electron";
import { networkInterfaces } from "node:os";
import site from "../site.config.json";

const PORT = Number(process.env.EARSYNC_PORT ?? 3123);
/**
 * Page the window loads. The installed app uses the live website (so phones
 * join via its public /listen link); `npm run electron:dev` uses the local
 * dev server, where localhost keeps it a secure context (needed for capture).
 */
const HOST_URL = process.env.EARSYNC_URL ?? (app.isPackaged ? site.siteUrl : `http://localhost:${PORT}`);

/** First private IPv4 address, so phones on the same Wi‑Fi can open the listen link. */
function lanAddress(): string | null {
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === "IPv4" && !a.internal) return a.address;
    }
  }
  return null;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 960,
    height: 900,
    title: "EarSync",
    webPreferences: { contextIsolation: true, sandbox: true },
  });

  const url = new URL(HOST_URL);
  // The QR code must not point at localhost: tell the page the LAN origin.
  const ip = lanAddress();
  if (url.hostname === "localhost" && ip) url.searchParams.set("listenOrigin", `http://${ip}:${url.port || PORT}`);
  void win.loadURL(url.toString());

  // Keep the window on EarSync; open everything else (GitHub, help links) in the browser.
  const isOwn = (target: string) => new URL(target).origin === url.origin;
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    void shell.openExternal(target);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, target) => {
    if (!isOwn(target)) {
      e.preventDefault();
      void shell.openExternal(target);
    }
  });
}

app.whenReady().then(() => {
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    // getDisplayMedia needs a video track, but the page disables it and never
    // sends it. Use our own window as the video: unlike a screen source, that
    // needs no Screen Recording permission, so macOS only asks for audio.
    if (request.frame) {
      callback({ video: request.frame, audio: "loopback" });
      return;
    }
    try {
      const sources = await desktopCapturer.getSources({ types: ["screen"] });
      if (sources.length === 0) return callback(null);
      callback({ video: sources[0], audio: "loopback" });
    } catch (e) {
      console.error("[syncear] display media request failed", e);
      callback(null);
    }
  });

  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
