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
  headers: async () => [
    { source: "/:path*", headers: [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "X-Frame-Options", value: "SAMEORIGIN" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    ] },
    // The page and the guide share this address, see proxy.ts. A cache has to tell them apart, or ask again. The server of
    // Next.js puts its own Vary on the page in place of this one, so there Cache-Control is what keeps them apart.
    { source: "/", headers: [{ key: "Vary", value: "Accept" }, { key: "Cache-Control", value: "public, max-age=0, must-revalidate" }, { key: "Link", value: '</llms.txt>; rel="alternate"; type="text/plain"' }] },
    // The film, its takes and the WebAssembly belong together. Ask each time, and a matching ETag costs nothing.
    { source: "/samples/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=0, must-revalidate" }] },
    { source: "/sql-wasm.wasm", headers: [{ key: "Content-Type", value: "application/wasm" }, { key: "Cache-Control", value: "public, max-age=0, must-revalidate" }] },
  ],
};
export default config;
