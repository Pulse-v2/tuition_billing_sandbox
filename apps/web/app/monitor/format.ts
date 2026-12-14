/** "42s", "3m 5s", "2h 10m" — relative times on the Monitor. */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** "in 12s" for a future time, "due" once it has passed. */
export function formatCountdown(at: string, now: number): string {
  const ms = Date.parse(at) - now;
  return ms > 500 ? `in ${formatDuration(ms)}` : "due";
}

/** Wall-clock time of an event, in the viewer's zone (client only: differs from the server's). */
export function formatClock(at: string): string {
  return new Date(at).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/** 1,284 / 12.9K — compact counts for stat tiles. */
export function formatCount(n: number): string {
  return n < 10_000
    ? n.toLocaleString("en-US")
    : new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}
