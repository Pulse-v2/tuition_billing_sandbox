// pnpm worker:supervised — run the worker and restart it whenever it exits with an error, like Fly.io's restart
// policy does in production. This is what makes the Chaos panel's "Kill next charge" recoverable locally.
//
// - Non-zero exit (or killed by a signal) → restart after 1 s (backing off to 10 s if it keeps crashing at once).
// - Exit code 0 (graceful shutdown) → stop.
// - Ctrl+C / SIGTERM → forward to the worker, wait for its graceful shutdown, then exit.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const log = (msg) => console.log(`[supervisor ${new Date().toISOString()}] ${msg}`);

let child = null;
let stopping = false;
let delayMs = 1_000;
let restarts = 0;

function start() {
  const startedAt = Date.now();
  child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd,
    stdio: "inherit",
    env: process.env,
  });
  log(`worker started (pid ${child.pid}${restarts ? `, restart #${restarts}` : ""})`);

  child.on("exit", (code, signal) => {
    child = null;
    if (stopping || code === 0) {
      log(`worker exited (${signal ?? `code ${code}`}); supervisor done`);
      process.exit(code ?? 0);
    }
    // Crash-looping right after start: back off. A worker that ran a while restarts quickly again.
    delayMs = Date.now() - startedAt < 5_000 ? Math.min(delayMs * 2, 10_000) : 1_000;
    restarts += 1;
    log(`worker exited (${signal ?? `code ${code}`}) — restarting in ${delayMs / 1000}s`);
    setTimeout(() => {
      if (!stopping) start();
    }, delayMs);
  });
}

function stop(signal) {
  if (stopping) return;
  stopping = true;
  if (child) {
    log(`${signal}: stopping the worker`);
    child.kill(signal);
  } else {
    process.exit(0);
  }
}

process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));
start();
