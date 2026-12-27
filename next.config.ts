import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  agentRules: false,
  // pdf.js loads its worker from disk, so it must not be bundled.
  serverExternalPackages: ["pdfjs-dist"],
};

export default nextConfig;
