import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node22",
  platform: "node",
  clean: true,
  sourcemap: true,
  // Workspace packages export TypeScript source, so bundle them into the worker build.
  noExternal: [/^@tbs\//],
});
