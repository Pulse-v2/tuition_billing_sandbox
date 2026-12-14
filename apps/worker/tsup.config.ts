import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node22",
  platform: "node",
  clean: true,
  sourcemap: true,
  // One self-contained file: workspace packages (TypeScript source) and every npm dependency are bundled, so the
  // Docker runtime image needs only `node` and dist/ — no node_modules, no pnpm.
  noExternal: [/.*/],
  // Bundled CommonJS dependencies (pino, stripe…) call require() for Node built-ins; ESM has no require.
  banner: {
    js: 'import { createRequire as __tbsCreateRequire } from "node:module"; const require = __tbsCreateRequire(import.meta.url);',
  },
});
