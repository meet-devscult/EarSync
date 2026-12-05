# EarSync

Stream a Chrome tab's audio (e.g. Netflix) from your Mac to 2–3 iPhones on the same Wi‑Fi, live, over peer‑to‑peer WebRTC. Each person hears the movie in their own wired earphones. Nothing to install on the phones: they open a link in Safari.

**Production:** https://earsync-eta.vercel.app

## How to use

**Mac (Chrome)**
1. Open the production URL in Google Chrome.
2. Click **Start sharing**.
3. In the picker choose the **Chrome Tab** tab, pick the Netflix tab, and make sure **"Also share tab audio"** is ON.
4. Optional: untick **"Also play on Mac speakers"** before sharing if only the phones should play sound.

**iPhones (Safari)**
1. Join the **same Wi‑Fi** as the Mac.
2. Scan the QR code (or open the link / type the 6‑letter code at `/listen`).
3. Tap **Tap to listen**, then plug in your earphones.
4. Keep the page open and don't lock the phone.

## Features

- Host: QR code + link + big room code, live per‑listener stats (RTT, jitter, packets lost, jitter buffer, estimated latency, bitrate), Kick, Stop sharing (also handles Chrome's own "Stop sharing" bar).
- Listener: name (remembered), mute, volume (desktop only, see below), live latency, Screen Wake Lock, auto‑reconnect with backoff (host restarts, Wi‑Fi blips, phone wakes up).
- **Sync test**: the Mac beeps and flashes white every second, sending the beeps instead of tab audio; phones flash on each received beep. Film both screens with a slow‑motion camera and count frames between the flashes to measure end‑to‑end delay. It works without sharing a tab, too.
- **Debug panel** (`/?debug=1`): switch Opus ptime (10/20 ms), bitrate (64/128/192k), FEC on/off live, and compare the average measured latency per setting.

## Mac app

The **EarSync for Mac** app captures **all system audio**, so you can play from Safari, Spotify or any other app, not just a Chrome tab. The website keeps working on its own (Chrome tab audio). The web-only version is tagged `v1`.

**Download:** the website shows a **Download for Mac** button. It links to `EarSync.dmg` on the latest [GitHub release](https://github.com/meet-devscult/EarSync/releases/latest). macOS 14.2 or later, Apple Silicon and Intel.

The app isn't notarized yet (no Apple Developer ID). On first launch macOS may block it: open **System Settings → Privacy & Security** and click **Open Anyway**. The first time you share, allow EarSync to record system audio.

The installed app loads the live website (`siteUrl` in [`site.config.json`](site.config.json)), so web updates reach it without a new download. Phones join through the website's `/listen` link as usual.

**Develop** (two terminals; the app loads `http://localhost:3123` and points the QR code at this Mac's Wi‑Fi address):

```bash
npm run dev -- -p 3123
```

```bash
npm run electron:dev
```

**Release a new app version:**

1. Bump `version` in `package.json`.
2. Build the universal DMG (written to `release/EarSync.dmg`, ad-hoc signed):
   ```bash
   npm run electron:dist
   ```
3. Publish it as a GitHub release, keeping the file name `EarSync.dmg` so the website's download link keeps working:
   ```bash
   gh release create v2.0.0 release/EarSync.dmg --title "EarSync for Mac 2.0.0"
   ```

Things to know:
- It captures everything the computer plays, including notification sounds.
- The Mac always plays the sound too.
- DRM streams (e.g. Netflix in Safari) may come through silent. Not tested yet.

## Low‑latency design

| Technique | Where |
|---|---|
| Opus only, `stereo=1; sprop-stereo=1; maxaveragebitrate=128000; useinbandfec=1; usedtx=0; minptime=10; ptime=10` + `a=ptime:10` (10 ms frames) | `src/lib/sdp.ts`, applied to the host's offer **and** the listener's answer (the answer is what configures the Mac's encoder) |
| `sender.setParameters({ maxBitrate, priority: "high", networkPriority: "high" })` | `src/lib/host-session.ts` |
| `receiver.jitterBufferTarget = 0` (fallback `playoutDelayHint`), feature‑detected | `src/lib/listener-session.ts` |
| Echo cancellation / noise suppression / AGC off; `contentHint = "music"` | capture constraints |
| Direct P2P mesh (Mac → each phone), STUN only | `src/lib/config.ts` |

**Estimated latency** = RTT/2 + the phone's current jitter‑buffer delay + one Opus frame. It doesn't include Chrome's capture pipeline or the iPhone's audio output (~10–20 ms with wired earphones; Bluetooth adds 100–200 ms+). On a good 5 GHz network, expect roughly 40–80 ms estimated, so ≤100 ms end to end. Safari doesn't support `jitterBufferTarget`, so its adaptive jitter buffer sets the floor. Expect the Mac speakers to be slightly *ahead* of the phones.

## Troubleshooting

**"No capturable source was found" / sharing fails in Zen, Firefox or Safari.** Only Chromium browsers (Chrome, Edge, Brave, Arc, Opera, Vivaldi) can capture a tab's audio. Firefox, Firefox forks such as Zen, and Safari can share the screen but never its sound. Firefox even fails with this error as soon as audio is requested. The host page detects these browsers and shows a warning. Open the host page in Chrome, and play Netflix in Chrome too, because only a tab in the same browser can be captured.

**"No audio was shared" / no audio track.** Chrome only captures audio from a **tab** (or the entire screen on some systems), not a window. In the picker choose **Chrome Tab**, select the Netflix tab, and switch on **"Also share tab audio"** at the bottom‑left. Click **Try again**.

**Netflix plays on the Mac but the phones are silent.**
- Make sure the shared tab is the one actually playing. Use Chrome's "Share this tab instead" bar if you switched tabs.
- Make sure the tab isn't muted (right‑click the tab → **Unmute site**). A muted tab captures silence.
- Netflix's DRM blacks out the captured *video*. That's expected, and we don't send video anyway. Tab *audio* normally captures fine. If it's still silent, reload the Netflix tab, start playback, then stop and start sharing again.
- Run **Sync test**: if the phones hear beeps, the network path works and the issue is capture.

**iPhone stops playing when the screen locks.** iOS suspends Safari pages that aren't visible. The page requests a Screen Wake Lock, but **Low Power Mode** blocks it. Turn Low Power Mode off, or set Settings → Display & Brightness → Auto‑Lock → **Never** while watching. When you come back, the page reconnects automatically.

**Phones on different networks / mobile data.** Only STUN is configured, which is fine on the same LAN. Across networks (mobile data, guest Wi‑Fi with client isolation, corporate Wi‑Fi), a direct P2P path often can't be found, and the phone will sit at "Reconnecting". Put everyone on the same normal Wi‑Fi. If you really need it, add a TURN server to `ICE_SERVERS` in `src/lib/config.ts` (that's usually a paid service and adds latency).

**"Tap again to play" / no sound until tapping (Safari autoplay).** iOS only allows audio after a tap. The page plays inside the "Tap to listen" gesture, but if Safari still blocks it, tap the **Tap again** button. Check that the ring/silent switch isn't the problem: EarSync uses a media element, so the silent switch should *not* mute it. Also check the volume buttons and that the earphones are fully plugged in.

**Volume slider missing on iPhone.** iOS ignores page volume control. Use the hardware volume buttons. Mute works.

**Stuck at "Connecting…" everywhere.** The free PeerJS cloud signaling server may be down or rate‑limited. Wait a minute or self‑host (below).

## Develop

```bash
npm install
npm run dev      # http://localhost:3000 (getDisplayMedia works on localhost)
npm test         # vitest: SDP munging unit tests
npm run build    # static export to out/
```

Phones can't use `localhost`. Test with the deployed HTTPS URL. getDisplayMedia and WebRTC need a secure context.

## Project structure

```
app/
  layout.tsx, globals.css
  page.tsx                 host page (/)
  listen/page.tsx          listener page (/listen) – Suspense wrapper
  listen/ListenClient.tsx
src/lib/
  config.ts                ICE servers, PeerJS server, defaults (all tunables)
  signaling.ts             the only PeerJS importer – swap here for a self‑hosted PeerServer
  sdp.ts                   Opus SDP munging (pure functions)
  stats.ts                 getStats() → latency numbers
  host-session.ts          capture + per‑listener calls (framework‑agnostic)
  listener-session.ts      receive, play, reconnect, wake lock
  synctest.ts              beep generator + peak detector
  ui.ts                    small helpers
tests/sdp.test.ts
```

### Self‑hosting signaling

Run a PeerServer (`npx peerjs --port 9000`, behind HTTPS) and set `PEER_SERVER` in `src/lib/config.ts`, e.g. `{ host: "peer.example.com", port: 443, path: "/", secure: true }`.

## Privacy

No accounts, no database, no analytics. Audio goes directly from the Mac to each phone. The PeerJS server only relays the connection setup messages.
