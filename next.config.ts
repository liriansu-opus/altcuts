import type { NextConfig } from "next";

const config: NextConfig = {
  // Keep `next dev` from writing files into a fresh clone.
  agentRules: false,
  experimental: { agentUpgrade: false },
  reactStrictMode: false, // the player owns real <video> elements and an audio clock; mounting them twice only wastes decoders
  poweredByHeader: false,
  devIndicators: false,
  serverExternalPackages: ["sql.js"],
  // Films are read from disk only where ffmpeg exists, never inside a serverless bundle.
  outputFileTracingExcludes: { "/api/export-mp4": ["./public/samples/**"] },
  // New films on the server start as a copy of the bundled one.
  outputFileTracingIncludes: { "/api/mcp": ["./public/samples/default/film.cut.gz", "./node_modules/sql.js/dist/sql-wasm.wasm"] },
  // An agent that asks for Markdown gets the guide instead of the room.
  rewrites: async () => ({ beforeFiles: [{ source: "/", has: [{ type: "header", key: "accept", value: "(.*)text/markdown(.*)" }], destination: "/index.md" }], afterFiles: [], fallback: [] }),
  headers: async () => [
    { source: "/:path*", headers: [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "X-Frame-Options", value: "SAMEORIGIN" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    ] },
    { source: "/", headers: [{ key: "Vary", value: "Accept" }, { key: "Link", value: '</llms.txt>; rel="alternate"; type="text/plain"' }] },
    // The film, its takes and the WebAssembly belong together. Ask each time, and a matching ETag costs nothing.
    { source: "/samples/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=0, must-revalidate" }] },
    { source: "/sql-wasm.wasm", headers: [{ key: "Content-Type", value: "application/wasm" }, { key: "Cache-Control", value: "public, max-age=0, must-revalidate" }] },
  ],
};
export default config;
