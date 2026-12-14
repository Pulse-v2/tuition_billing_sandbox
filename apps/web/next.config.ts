import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// One env file for the whole monorepo: the repo-root .env.local (Next only reads apps/web by default).
// `next dev` / `next build` run with apps/web as the working directory. Variables already set (CI, Vercel)
// take precedence: process.loadEnvFile never overrides an existing value.
const rootEnv = path.resolve(process.cwd(), "../../.env.local");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const nextConfig: NextConfig = {
  // Workspace packages export TypeScript source.
  transpilePackages: ["@tbs/core", "@tbs/db", "@tbs/payments", "@tbs/documents"],
  // postgres.js is a Node library; keep it out of the bundler.
  serverExternalPackages: ["postgres"],
};

export default nextConfig;
