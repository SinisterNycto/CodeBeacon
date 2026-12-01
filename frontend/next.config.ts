import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained server for the Docker image; Vercel ignores it.
  output: "standalone",
  // Trace files from this folder, not from a lockfile Next finds further up.
  outputFileTracingRoot: path.join(__dirname),
};

export default nextConfig;
