import type { NextConfig } from "next";

// Fully static export: no serverless functions, no WebSockets on Vercel.
// Signaling goes through the PeerJS cloud server; media is peer-to-peer.
const nextConfig: NextConfig = {
  output: "export",
  // StrictMode double-mounts effects in dev, which would register the host
  // PeerJS id twice and race for the room code. Sessions clean up properly anyway.
  reactStrictMode: false,
  images: { unoptimized: true },
};

export default nextConfig;
