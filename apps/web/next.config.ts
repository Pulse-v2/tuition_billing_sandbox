import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Workspace packages export TypeScript source.
  transpilePackages: ["@tbs/core", "@tbs/db"],
};

export default nextConfig;
