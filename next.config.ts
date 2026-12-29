import type { NextConfig } from "next";
import { getAllowedDevOrigins } from "./lib/config";

const nextConfig: NextConfig = {
  allowedDevOrigins: getAllowedDevOrigins(),
  output: 'standalone',
  // EPUBs with illustrations go past the 10 MB default, which would cut the upload short.
  experimental: { proxyClientMaxBodySize: '200mb' },
  serverExternalPackages: ['better-sqlite3'],
};

export default nextConfig;
