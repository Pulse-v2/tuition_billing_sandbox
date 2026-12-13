import pino from "pino";

const log = pino({ name: "worker", level: process.env.LOG_LEVEL ?? "info" });

// Phase 0: no queue yet. Keep the process alive so `pnpm dev` behaves like the real worker.
// The poll loop, heartbeat and graceful shutdown of in-flight jobs arrive in Phase 3.
const keepAlive = setInterval(() => {}, 60_000);

function shutdown(signal: NodeJS.Signals): void {
  log.info({ signal }, "worker stopping");
  clearInterval(keepAlive);
  process.exit(0);
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

log.info({ node: process.version }, "worker started");
