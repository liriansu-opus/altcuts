import type { NextConfig } from "next";

const config: NextConfig = {
  reactStrictMode: false, // the player owns real <video> elements and an audio clock; mounting them twice only wastes decoders
  poweredByHeader: false,
  devIndicators: false,
  serverExternalPackages: ["sql.js"],
  // Films are read from disk only where ffmpeg exists, never inside a serverless bundle.
  outputFileTracingExcludes: { "/api/export-mp4": ["./public/samples/**"] },
};
export default config;
