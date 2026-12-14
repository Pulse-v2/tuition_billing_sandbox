"use client";

import { useEffect, useMemo, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import type {
  JobStatus,
  MonitorHeartbeat,
  MonitorJob,
  MonitorState,
  MonitorWebhookEvent,
} from "./types";
import { formatDuration } from "./format";
import {
  WebhookTable,
  type WebhookEventRow,
  fromWebhookRow,
  mergeWebhookEvent,
} from "./webhook-table";

/** A worker counts as alive if it beat within this window (it beats every 5 s). */
const LIVE_WINDOW_MS = 15_000;
const MAX_ROWS = 100;
const STATUSES: JobStatus[] = ["queued", "running", "succeeded", "failed", "dead"];

const BADGE: Record<JobStatus, string> = {
  queued: "bg-slate-100 text-slate-700",
  running: "bg-blue-100 text-blue-800",
  succeeded: "bg-emerald-100 text-emerald-800",
  failed: "bg-amber-100 text-amber-800",
  dead: "bg-red-100 text-red-800",
};

// Realtime rows arrive as the table's raw columns.
interface JobRow {
  id: string;
  type: string;
  status: JobStatus;
  attempts: number;
  max_attempts: number;
  run_at: string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

interface HeartbeatRow {
  worker_id: string;
  last_seen_at: string;
  stopped_at: string | null;
  jobs_processed: number | string;
}

/** Realtime sends Postgres text ("…+00:00"); the server sends ISO "…Z". Normalise so string sorting works. */
const iso = (value: string) => new Date(value).toISOString();
const isoOrNull = (value: string | null) => (value ? iso(value) : null);

function fromJobRow(row: JobRow): MonitorJob {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    runAt: iso(row.run_at),
    lastError: row.last_error,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    finishedAt: isoOrNull(row.finished_at),
  };
}

function fromHeartbeatRow(row: HeartbeatRow): MonitorHeartbeat {
  return {
    workerId: row.worker_id,
    lastSeenAt: iso(row.last_seen_at),
    stoppedAt: isoOrNull(row.stopped_at),
    jobsProcessed: Number(row.jobs_processed),
  };
}

/** Keep whichever copy is newer: a refetch can race with Realtime events. */
function mergeJob(map: Map<string, MonitorJob>, job: MonitorJob): void {
  const current = map.get(job.id);
  if (!current || current.updatedAt <= job.updatedAt) map.set(job.id, job);
}

type WorkerState = "live" | "stopped" | "stale";

function workerState(hb: MonitorHeartbeat, now: number): WorkerState {
  if (hb.stoppedAt) return "stopped";
  return now - Date.parse(hb.lastSeenAt) < LIVE_WINDOW_MS ? "live" : "stale";
}

export function MonitorView({
  schoolId,
  initialJobs,
  initialHeartbeats,
  initialWebhookEvents,
}: {
  schoolId: string;
  initialJobs: MonitorJob[];
  initialHeartbeats: MonitorHeartbeat[];
  initialWebhookEvents: MonitorWebhookEvent[];
}) {
  const [jobs, setJobs] = useState(() => new Map(initialJobs.map((j) => [j.id, j])));
  const [heartbeats, setHeartbeats] = useState(
    () => new Map(initialHeartbeats.map((h) => [h.workerId, h])),
  );
  const [webhookEvents, setWebhookEvents] = useState(
    () => new Map(initialWebhookEvents.map((e) => [e.id, e])),
  );
  const [realtime, setRealtime] = useState<string>("connecting");
  // null until mounted: relative times are client-only, so server and client render the same markup.
  const [now, setNow] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    let cancelled = false;
    const channel = supabase
      .channel(`monitor:${schoolId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "jobs", filter: `school_id=eq.${schoolId}` },
        (change) => {
          setJobs((prev) => {
            const next = new Map(prev);
            if (change.eventType === "DELETE") {
              const id = (change.old as Partial<JobRow>).id;
              if (id) next.delete(id);
            } else {
              mergeJob(next, fromJobRow(change.new as JobRow));
            }
            return next;
          });
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "worker_heartbeats" },
        (change) => {
          if (change.eventType === "DELETE") return;
          const hb = fromHeartbeatRow(change.new as HeartbeatRow);
          setHeartbeats((prev) => new Map(prev).set(hb.workerId, hb));
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "webhook_events",
          filter: `school_id=eq.${schoolId}`,
        },
        (change) => {
          if (change.eventType === "DELETE") return;
          const event = fromWebhookRow(change.new as WebhookEventRow);
          setWebhookEvents((prev) => {
            const next = new Map(prev);
            mergeWebhookEvent(next, event);
            return next;
          });
        },
      );

    // Catch up on anything that changed between the server render and the subscription becoming active.
    async function resync() {
      try {
        const response = await fetch(`/api/monitor/state?schoolId=${schoolId}`, {
          cache: "no-store",
        });
        if (!response.ok || cancelled) return;
        const state = (await response.json()) as MonitorState;
        setJobs((prev) => {
          const next = new Map(prev);
          for (const job of state.jobs) mergeJob(next, job);
          return next;
        });
        setHeartbeats((prev) => {
          const next = new Map(prev);
          for (const hb of state.heartbeats) {
            const current = next.get(hb.workerId);
            if (!current || current.lastSeenAt <= hb.lastSeenAt) next.set(hb.workerId, hb);
          }
          return next;
        });
        setWebhookEvents((prev) => {
          const next = new Map(prev);
          for (const event of state.webhookEvents) mergeWebhookEvent(next, event);
          return next;
        });
      } catch {
        // Next resync (on reconnect) will try again.
      }
    }

    // SUBSCRIBED means the channel joined; postgres_changes are only flowing once the server sends this system
    // message. Events before it are lost, so mark the view live and resync only then.
    channel.on("system", {}, (payload: { extension?: string; status?: string }) => {
      if (payload.extension !== "postgres_changes") return;
      if (payload.status === "ok") {
        void resync().then(() => {
          if (!cancelled) setRealtime("live");
        });
      } else {
        setRealtime("error");
      }
    });

    // Realtime applies RLS with the signed-in user's token.
    void supabase.realtime.setAuth().then(() => {
      if (cancelled) return;
      channel.subscribe((status) => {
        if (status !== "SUBSCRIBED") setRealtime(status.toLowerCase());
        else setRealtime((current) => (current === "live" ? current : "subscribing"));
      });
    });

    return () => {
      cancelled = true;
      void supabase.removeChannel(channel);
    };
  }, [schoolId]);

  const rows = useMemo(
    () =>
      [...jobs.values()]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
        .slice(0, MAX_ROWS),
    [jobs],
  );
  const counts = useMemo(() => {
    const c: Record<JobStatus, number> = {
      queued: 0,
      running: 0,
      succeeded: 0,
      failed: 0,
      dead: 0,
    };
    for (const j of rows) c[j.status] += 1;
    return c;
  }, [rows]);

  const workers = useMemo(
    () =>
      [...heartbeats.values()].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt)).slice(0, 5),
    [heartbeats],
  );
  const overall: WorkerState | "none" =
    now === null || workers.length === 0
      ? "none"
      : workers.some((w) => workerState(w, now) === "live")
        ? "live"
        : workerState(workers[0]!, now);

  async function enqueueDemo(kind: "sleep" | "flaky") {
    setBusy(kind);
    setMessage(null);
    try {
      const response = await fetch("/api/monitor/enqueue-demo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind }),
      });
      const body = await response.json();
      setMessage(
        response.ok
          ? `Enqueued ${body.enqueued} demo.${kind} jobs`
          : (body.message ?? "Request failed"),
      );
    } catch {
      setMessage("Network error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <section aria-label="Workers" className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="flex items-center gap-2" data-testid="worker-status" data-state={overall}>
          <span
            aria-hidden
            className={`inline-block h-3 w-3 rounded-full ${
              overall === "live"
                ? "bg-emerald-500"
                : overall === "stopped"
                  ? "bg-slate-400"
                  : "bg-red-500"
            }`}
          />
          <span className="text-sm font-medium">
            {overall === "live"
              ? "Worker online"
              : overall === "stopped"
                ? "Worker stopped"
                : overall === "stale"
                  ? "Worker not responding"
                  : "No worker seen"}
          </span>
        </div>
        {now !== null &&
          workers.map((w) => (
            <span key={w.workerId} className="text-xs text-slate-500" title={w.workerId}>
              {w.workerId.length > 24 ? `${w.workerId.slice(0, 24)}…` : w.workerId}:{" "}
              {workerState(w, now)}, seen {formatDuration(now - Date.parse(w.lastSeenAt))} ago,{" "}
              {w.jobsProcessed} processed
            </span>
          ))}
        <span
          className="ml-auto text-xs text-slate-500"
          data-testid="realtime-status"
          data-state={realtime}
        >
          Realtime: {realtime}
        </span>
      </section>

      <section aria-label="Demo jobs" className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void enqueueDemo("sleep")}
          disabled={busy !== null}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
        >
          Enqueue 50 demo.sleep
        </button>
        <button
          type="button"
          onClick={() => void enqueueDemo("flaky")}
          disabled={busy !== null}
          className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium disabled:opacity-60"
        >
          Enqueue 20 demo.flaky
        </button>
        {message ? (
          <span role="status" className="text-sm text-slate-600">
            {message}
          </span>
        ) : null}
        <span className="ml-auto flex gap-2 text-xs">
          {STATUSES.map((s) => (
            <span key={s} className={`rounded px-2 py-0.5 ${BADGE[s]}`} data-testid={`count-${s}`}>
              {s} {counts[s]}
            </span>
          ))}
        </span>
      </section>

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm" aria-label="Jobs">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
            <tr>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Type</th>
              <th className="px-3 py-2">Attempts</th>
              <th className="px-3 py-2">Next run</th>
              <th className="px-3 py-2">Age</th>
              <th className="px-3 py-2">Last error</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                  No jobs yet. Enqueue some demo jobs.
                </td>
              </tr>
            ) : (
              rows.map((job) => (
                <tr
                  key={job.id}
                  data-testid="job-row"
                  data-job-id={job.id}
                  data-type={job.type}
                  data-status={job.status}
                  className="border-b border-slate-100 last:border-0"
                >
                  <td className="px-3 py-1.5">
                    <span
                      className={`rounded px-2 py-0.5 text-xs font-medium ${BADGE[job.status]}`}
                    >
                      {job.status}
                    </span>
                  </td>
                  <td className="px-3 py-1.5 font-mono text-xs">{job.type}</td>
                  <td className="px-3 py-1.5 tabular-nums">
                    {job.attempts}/{job.maxAttempts}
                  </td>
                  <td className="px-3 py-1.5 tabular-nums text-slate-600">
                    {job.status === "queued" && now !== null && Date.parse(job.runAt) > now
                      ? `in ${formatDuration(Date.parse(job.runAt) - now)}`
                      : "—"}
                  </td>
                  <td className="px-3 py-1.5 tabular-nums text-slate-600">
                    {now !== null ? formatDuration(now - Date.parse(job.createdAt)) : ""}
                  </td>
                  <td
                    className="max-w-md truncate px-3 py-1.5 text-xs text-red-700"
                    title={job.lastError ?? ""}
                  >
                    {job.lastError ?? ""}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <WebhookTable events={[...webhookEvents.values()]} now={now} />
    </div>
  );
}
