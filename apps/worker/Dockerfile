# syntax=docker/dockerfile:1
# Worker image for Fly.io. Build from the repo root (the worker bundles the workspace packages):
#   docker build -f apps/worker/Dockerfile -t tbs-worker .
# The build stage installs only the worker and its workspace dependencies and bundles everything into one file
# (tsup.config.ts); the runtime stage is node + dist/index.js: no pnpm, no node_modules, no source.

FROM node:22-slim AS build
ENV CI=true
RUN corepack enable
WORKDIR /repo

# Manifests first, so the dependency layer is cached until a manifest or the lockfile changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/worker/package.json apps/worker/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/documents/package.json packages/documents/
COPY packages/payments/package.json packages/payments/
RUN pnpm install --frozen-lockfile --filter "@tbs/worker..."

COPY tsconfig.base.json ./
COPY packages packages
COPY apps/worker apps/worker
RUN pnpm --filter @tbs/worker build

FROM node:22-slim AS runtime
ENV NODE_ENV=production \
    # 256 MB machine: leave room for the runtime outside the V8 heap.
    NODE_OPTIONS=--max-old-space-size=192
WORKDIR /app
COPY --from=build /repo/apps/worker/dist/index.js ./dist/index.js
RUN echo '{"type":"module"}' > package.json
USER node
# SIGTERM (fly.toml kill_signal) → graceful shutdown: running jobs finish, the heartbeat is marked stopped.
CMD ["node", "dist/index.js"]
