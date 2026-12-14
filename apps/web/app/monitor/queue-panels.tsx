"use client";

import { useState } from "react";
import { formatCountdown, formatDuration } from "./format";
import { ThroughputChart } from "./throughput-chart";
import type { JobStatus, MonitorAggregates, MonitorScheduled } from "./types";
import { Badge, Panel, Stat, type Tone } from "./ui";

export const JOB_TONE: Record<JobStatus, Tone> = {
  queued: "idle",
  running: "running",
  succeeded: "ok",
  failed: "bad",
  dead: "bad",
};

const STATUSES: JobStatus[] = ["queued", "running", "succeeded", "failed", "dead"];

export function QueueCountsPanel({ counts }: { counts: MonitorAggregates["jobCounts"] }) {
  const total = STATUSES.reduce((n, s) => n + counts[s], 0);
  return (
    <Panel title="Job queue" aside={`${total.toLocaleString("en-US")} jobs`} className="h-56">
      <div className="grid grid-cols-2 gap-x-4 gap-y-2">
        <Stat
          label="Queued"
          value={counts.queued}
          note="waiting to run"
          tone="idle"
          testId="count-queued"
          dataValue={counts.queued}
        />
        <Stat
          label="Running"
          value={counts.running}
          note="leased by a worker"
          tone={counts.running ? "running" : "idle"}
          testId="count-running"
          dataValue={counts.running}
        />
        <Stat
          label="Succeeded"
          value={counts.succeeded}
          note="done"
          tone="ok"
          testId="count-succeeded"
          dataValue={counts.succeeded}
        />
        <Stat
          label="Failed / dead"
          value={counts.failed + counts.dead}
          note={`${counts.failed} failed · ${counts.dead} dead`}
          tone={counts.failed + counts.dead ? "bad" : "idle"}
          testId="count-dead"
          dataValue={counts.dead}
        />
      </div>
    </Panel>
  );
}

export function ThroughputPanel({
  throughput,
  mounted,
}: {
  throughput: MonitorAggregates["throughput"];
  mounted: boolean;
}) {
  return (
    <Panel title="Throughput" aside="jobs finished per minute" className="h-[14rem]">
      <ThroughputChart points={throughput} mounted={mounted} />
    </Panel>
  );
}

const KIND: Record<
  MonitorScheduled["kind"],
  { tone: Tone; label: (j: MonitorScheduled) => string }
> = {
  retry: { tone: "warn", label: (j) => `retry · attempt ${j.attempts + 1}/${j.maxAttempts}` },
  dunning: { tone: "warn", label: (j) => `card retry · charge #${j.attemptNo}` },
  delayed: { tone: "chaos", label: () => "held" },
  reclaim: { tone: "bad", label: () => "worker lost · reclaim" },
};

export function ScheduledPanel({
  scheduled,
  total,
  now,
}: {
  scheduled: MonitorAggregates["scheduled"];
  total: number;
  now: number | null;
}) {
  return (
    <Panel
      title="Scheduled retries"
      aside={`${total} waiting`}
      className="h-[10rem]"
      bodyClassName="overflow-y-auto"
    >
      {scheduled.length === 0 ? (
        <p className="text-sm text-slate-500">
          Nothing waiting. Failed jobs and card retries appear here with a countdown.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-slate-100 text-sm">
          {scheduled.map((j) => (
            <li
              key={j.id}
              data-testid="scheduled-item"
              data-kind={j.kind}
              data-type={j.type}
              className="flex items-center gap-2 py-1"
            >
              <span className="w-36 shrink-0 truncate font-mono text-xs" title={j.type}>
                {j.type}
              </span>
              <Badge tone={KIND[j.kind].tone}>{KIND[j.kind].label(j)}</Badge>
              <span
                className="ml-auto shrink-0 tabular-nums text-slate-700"
                title={j.lastError ?? ""}
              >
                {now === null ? "" : formatCountdown(j.at, now)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function DeadLettersPanel({
  deadLetters,
  total,
  now,
  onRetried,
}: {
  deadLetters: MonitorAggregates["deadLetters"];
  total: number;
  now: number | null;
  onRetried: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function retry(id: string) {
    setBusy(id);
    setMessage(null);
    try {
      const response = await fetch(`/api/monitor/jobs/${id}/retry`, { method: "POST" });
      const body = (await response.json()) as { message?: string };
      setMessage(response.ok ? "Job re-queued" : (body.message ?? "Retry failed"));
      if (response.ok) onRetried();
    } catch {
      setMessage("Network error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <Panel
      title="Dead letters"
      aside={message ? <span role="status">{message}</span> : `${total} total`}
      className="h-[8rem]"
      bodyClassName="overflow-y-auto"
    >
      {deadLetters.length === 0 ? (
        <p className="text-sm text-slate-500">No dead or failed jobs.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-slate-100 text-sm">
          {deadLetters.map((j) => (
            <li
              key={j.id}
              data-testid="dead-letter"
              data-job-id={j.id}
              className="flex items-center gap-2 py-1"
            >
              <Badge tone="bad">{j.status}</Badge>
              <span className="w-32 shrink-0 truncate font-mono text-xs" title={j.type}>
                {j.type}
              </span>
              <span
                className="min-w-0 flex-1 truncate text-xs text-red-700"
                title={j.lastError ?? ""}
              >
                {j.lastError ?? ""}
              </span>
              <span className="shrink-0 text-xs tabular-nums text-slate-500">
                {now !== null && j.finishedAt
                  ? `${formatDuration(now - Date.parse(j.finishedAt))} ago`
                  : ""}
              </span>
              <button
                type="button"
                onClick={() => void retry(j.id)}
                disabled={busy !== null}
                className="shrink-0 rounded border border-slate-300 px-2 py-0.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50"
              >
                Retry
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
