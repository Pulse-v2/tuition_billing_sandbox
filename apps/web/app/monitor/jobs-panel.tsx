"use client";

import { useMemo, useState } from "react";
import { formatDuration } from "./format";
import { JOB_TONE } from "./queue-panels";
import type { MonitorJob } from "./types";
import { Badge } from "./ui";

const MAX_ROWS = 100;

/** Latest jobs of the school with their live state, plus buttons that enqueue demo load. */
export function JobsPanel({ jobs, now }: { jobs: MonitorJob[]; now: number | null }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // "" = every type. After a billing run, PDF and email jobs outnumber everything else: filter to follow one kind.
  const [typeFilter, setTypeFilter] = useState("");
  const types = useMemo(() => [...new Set(jobs.map((j) => j.type))].sort(), [jobs]);
  const rows = useMemo(
    () =>
      jobs
        .filter((j) => typeFilter === "" || j.type === typeFilter)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
        .slice(0, MAX_ROWS),
    [jobs, typeFilter],
  );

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
    <section className="flex flex-col gap-2" aria-label="Recent jobs">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-sm font-semibold text-slate-800">Recent jobs</h2>
        <label className="flex items-center gap-1.5 text-xs text-slate-600">
          Type
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-xs"
            aria-label="Job type"
          >
            <option value="">all</option>
            {(typeFilter && !types.includes(typeFilter) ? [...types, typeFilter] : types).map(
              (t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ),
            )}
          </select>
        </label>
        <section aria-label="Demo jobs" className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void enqueueDemo("sleep")}
            disabled={busy !== null}
            className="rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60"
          >
            Enqueue 50 demo.sleep
          </button>
          <button
            type="button"
            onClick={() => void enqueueDemo("flaky")}
            disabled={busy !== null}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium disabled:opacity-60"
          >
            Enqueue 20 demo.flaky
          </button>
          {message ? (
            <span role="status" className="text-sm text-slate-600">
              {message}
            </span>
          ) : null}
        </section>
      </div>
      <div className="h-80 overflow-y-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm" aria-label="Jobs">
          <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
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
                    <Badge tone={JOB_TONE[job.status]}>{job.status}</Badge>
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
    </section>
  );
}
