/**
 * Retry delays for the job queue: exponential backoff with "full jitter", capped, then scaled.
 *
 *   ceiling(attempt) = min(capMs, baseMs * 2^(attempt - 1))
 *   delay            = floor(random() * ceiling * timeScale)
 *
 * Full jitter spreads retries of jobs that failed together (e.g. a provider outage) over the whole window.
 * `timeScale` is DEMO_TIME_SCALE (CLAUDE.md rule 10): 0.001 turns hours into seconds for demos.
 */
export interface BackoffOptions {
  /** Ceiling of the first retry. Default 1 s. */
  baseMs?: number;
  /** Largest ceiling. Default 1 h. */
  capMs?: number;
  /** DEMO_TIME_SCALE multiplier. Default 1. */
  timeScale?: number;
  /** Returns a number in [0, 1). Injected so tests are deterministic. Default Math.random. */
  random?: () => number;
}

export const DEFAULT_BACKOFF_BASE_MS = 1_000;
export const DEFAULT_BACKOFF_CAP_MS = 3_600_000;

function assertTimeScale(timeScale: number): void {
  if (!Number.isFinite(timeScale) || timeScale < 0) {
    throw new RangeError(`timeScale must be a finite number >= 0, got ${timeScale}`);
  }
}

/** Upper bound of the delay for `attempt` (1-based), before jitter and time scale. */
export function backoffCeilingMs(
  attempt: number,
  baseMs = DEFAULT_BACKOFF_BASE_MS,
  capMs = DEFAULT_BACKOFF_CAP_MS,
): number {
  if (!Number.isSafeInteger(attempt) || attempt < 1) {
    throw new RangeError(`attempt must be an integer >= 1, got ${attempt}`);
  }
  if (!(baseMs > 0) || !(capMs > 0)) throw new RangeError("baseMs and capMs must be > 0");
  // 2^(attempt-1) overflows to Infinity for large attempts; min() keeps the cap.
  return Math.min(capMs, baseMs * 2 ** (attempt - 1));
}

/** Delay in ms before retry number `attempt` (the attempt that just failed, 1-based). */
export function backoffMs(attempt: number, options: BackoffOptions = {}): number {
  const timeScale = options.timeScale ?? 1;
  assertTimeScale(timeScale);
  const ceiling = backoffCeilingMs(attempt, options.baseMs, options.capMs);
  const r = (options.random ?? Math.random)();
  if (!(r >= 0 && r <= 1))
    throw new RangeError(`random() must return a number in [0, 1], got ${r}`);
  return Math.floor(r * ceiling * timeScale);
}

/** Read DEMO_TIME_SCALE (default 1). Throws on garbage so a typo cannot silently disable delays. */
export function parseTimeScale(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return 1;
  const n = Number(value);
  assertTimeScale(n);
  return n;
}
