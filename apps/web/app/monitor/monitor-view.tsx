"use client";

import { useMemo } from "react";
import { ChaosPanel } from "./chaos-panel";
import { JobsPanel } from "./jobs-panel";
import { LedgerPanel } from "./ledger-panel";
import {
  DeadLettersPanel,
  QueueCountsPanel,
  ScheduledPanel,
  ThroughputPanel,
} from "./queue-panels";
import { TimelinePanel } from "./timeline-panel";
import type { MonitorState } from "./types";
import { useMonitorStream, useNow } from "./use-monitor-stream";
import { WebhookTable } from "./webhook-table";
import { WebhooksPanel } from "./webhooks-panel";
import { visibleWorkers, WorkersPanel, workerState, type WorkerState } from "./workers-panel";

/**
 * The System Monitor: workers, ledger health, webhooks and the queue on top; the live event timeline with
 * scheduled retries and dead letters beside it; the Chaos panel (admins, CHAOS_ENABLED) below; then the raw
 * job and webhook lists. Every panel has a fixed height and scrolls inside, so live updates never move the layout.
 */
export function MonitorView({
  schoolId,
  initial,
  showChaos,
}: {
  schoolId: string;
  initial: MonitorState;
  showChaos: boolean;
}) {
  const { store, realtime, refetch } = useMonitorStream(schoolId, initial);
  const now = useNow();
  const mounted = now !== null;

  const heartbeats = useMemo(() => [...store.heartbeats.values()], [store.heartbeats]);
  const workers = visibleWorkers(heartbeats, now);
  const overall: WorkerState | "none" =
    now === null || workers.length === 0
      ? "none"
      : workers.some((w) => workerState(w, now) === "live")
        ? "live"
        : workerState(workers[0]!, now);
  const { stats } = store;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <span className="flex items-center gap-2" data-testid="worker-status" data-state={overall}>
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
          <span className="font-medium">
            {overall === "live"
              ? "Worker online"
              : overall === "stopped"
                ? "Worker stopped"
                : overall === "stale"
                  ? "Worker not responding"
                  : "No worker seen"}
          </span>
        </span>
        {stats.flags.length > 0 ? (
          <span className="rounded bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-800">
            ⚡ {stats.flags.length} chaos flag{stats.flags.length === 1 ? "" : "s"} active
          </span>
        ) : null}
        <span
          className="ml-auto flex items-center gap-1.5 text-xs text-slate-500"
          data-testid="realtime-status"
          data-state={realtime}
        >
          <span
            aria-hidden
            className={`inline-block h-2 w-2 rounded-full ${realtime === "live" ? "bg-emerald-500" : realtime === "error" ? "bg-red-500" : "bg-amber-400"}`}
          />
          Realtime: {realtime}
        </span>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <WorkersPanel heartbeats={heartbeats} now={now} />
        <LedgerPanel ledger={stats.ledger} />
        <WebhooksPanel webhooks={stats.webhooks} />
        <QueueCountsPanel counts={stats.jobCounts} />
      </div>

      <div className="grid gap-4 xl:grid-cols-5">
        <div className="min-w-0 xl:col-span-3">
          <TimelinePanel items={store.timeline} families={store.families} mounted={mounted} />
        </div>
        <div className="flex min-w-0 flex-col gap-4 xl:col-span-2">
          <ThroughputPanel throughput={stats.throughput} mounted={mounted} />
          <ScheduledPanel scheduled={stats.scheduled} total={stats.scheduledTotal} now={now} />
          <DeadLettersPanel
            deadLetters={stats.deadLetters}
            total={stats.deadLetterTotal}
            now={now}
            onRetried={() => void refetch()}
          />
        </div>
      </div>

      {showChaos ? (
        <ChaosPanel
          families={store.families}
          flags={stats.flags}
          now={now}
          onChanged={() => void refetch()}
        />
      ) : null}

      <JobsPanel jobs={[...store.jobs.values()]} now={now} />
      <WebhookTable events={[...store.webhookEvents.values()]} now={now} />
    </div>
  );
}
