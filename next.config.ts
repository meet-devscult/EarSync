import type { NextConfig } from "next";
import { networkInterfaces } from "node:os";

// Let phones on the same Wi‑Fi load the dev server via this Mac's LAN address
// (the desktop app's QR code points there). Dev only; ignored by `next build`.
const lanHosts = Object.values(networkInterfaces())
  .flat()
  .filter((a) => a && a.family === "IPv4" && !a.internal)
  .map((a) => a!.address);

// Fully static export: no serverless functions, no WebSockets on Vercel.
// Signaling goes through the PeerJS cloud server; media is peer-to-peer.
const nextConfig: NextConfig = {
  output: "export",
  // StrictMode double-mounts effects in dev, which would register the host
  // PeerJS id twice and race for the room code. Sessions clean up properly anyway.
  reactStrictMode: false,
  images: { unoptimized: true },
  allowedDevOrigins: lanHosts,
};

export default nextConfig;
