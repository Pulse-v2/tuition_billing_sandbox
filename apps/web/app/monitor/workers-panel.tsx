"use client";

import { formatDuration } from "./format";
import type { MonitorHeartbeat } from "./types";
import { Dot, Panel, type Tone } from "./ui";

/** A worker counts as alive if it beat within this window (it beats every 5 s). */
export const LIVE_WINDOW_MS = 15_000;

export type WorkerState = "live" | "stopped" | "stale";

export function workerState(hb: MonitorHeartbeat, now: number): WorkerState {
  if (hb.stoppedAt) return "stopped";
  return now - Date.parse(hb.lastSeenAt) < LIVE_WINDOW_MS ? "live" : "stale";
}

const STATE: Record<WorkerState, { tone: Tone; label: string }> = {
  live: { tone: "ok", label: "online" },
  stale: { tone: "bad", label: "not responding" },
  stopped: { tone: "idle", label: "stopped" },
};

/** Workers seen in the last hour, newest first (a restarted worker gets a new card; the dead one goes red). */
export function visibleWorkers(heartbeats: MonitorHeartbeat[], now: number | null) {
  return heartbeats
    .filter((h) => now === null || now - Date.parse(h.lastSeenAt) < 3_600_000)
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
    .slice(0, 4);
}

export function WorkersPanel({
  heartbeats,
  now,
}: {
  heartbeats: MonitorHeartbeat[];
  now: number | null;
}) {
  const workers = visibleWorkers(heartbeats, now);
  const online = now === null ? 0 : workers.filter((w) => workerState(w, now) === "live").length;
  return (
    <Panel
      title="Workers"
      aside={now === null ? "" : `${online} online`}
      className="h-56"
      bodyClassName="overflow-y-auto"
    >
      {workers.length === 0 ? (
        <p className="text-sm text-slate-500">
          No worker seen yet. Start one with pnpm worker:supervised.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {workers.map((w) => {
            const state = now === null ? null : workerState(w, now);
            return (
              <li
                key={w.workerId}
                data-testid="worker-card"
                data-state={state ?? "unknown"}
                className="rounded-md border border-slate-100 px-2.5 py-1.5"
              >
                <div className="flex items-center gap-2 text-sm">
                  <Dot tone={state ? STATE[state].tone : "idle"} pulse={state === "live"} />
                  <span className="truncate font-mono text-xs" title={w.workerId}>
                    {w.workerId}
                  </span>
                  <span className="ml-auto shrink-0 text-xs text-slate-600">
                    {state ? STATE[state].label : ""}
                  </span>
                </div>
                <div className="mt-0.5 flex gap-3 pl-4.5 text-xs tabular-nums text-slate-500">
                  <span>{w.jobsProcessed.toLocaleString("en-US")} processed</span>
                  {now !== null && state === "live" ? (
                    <span>up {formatDuration(now - Date.parse(w.startedAt))}</span>
                  ) : now !== null ? (
                    <span>last seen {formatDuration(now - Date.parse(w.lastSeenAt))} ago</span>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
