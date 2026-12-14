"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  addTimelineItems,
  invoiceItem,
  jobItem,
  ledgerItem,
  opsItem,
  webhookItem,
  type TimelineItem,
} from "./timeline";
import type {
  JobStatus,
  MonitorAggregates,
  MonitorFamily,
  MonitorHeartbeat,
  MonitorInvoice,
  MonitorJob,
  MonitorJournalEntry,
  MonitorOpsAction,
  MonitorState,
  MonitorWebhookEvent,
  WebhookStatus,
} from "./types";

/** Aggregates are refetched at most this often after Realtime events… */
const REFETCH_THROTTLE_MS = 1_000;
/** …and at least this often (time alone changes them: countdowns run out, minutes roll over). */
const REFETCH_INTERVAL_MS = 10_000;

export interface MonitorStore {
  jobs: Map<string, MonitorJob>;
  heartbeats: Map<string, MonitorHeartbeat>;
  webhookEvents: Map<string, MonitorWebhookEvent>;
  timeline: Map<string, TimelineItem>;
  stats: MonitorAggregates;
  families: MonitorFamily[];
}

type Action =
  | { type: "snapshot"; state: MonitorState }
  | { type: "job"; job: MonitorJob }
  | { type: "heartbeat"; heartbeat: MonitorHeartbeat }
  | { type: "webhook"; event: MonitorWebhookEvent }
  | { type: "ledger"; entry: MonitorJournalEntry }
  | { type: "invoice"; invoice: MonitorInvoice }
  | { type: "ops"; action: MonitorOpsAction };

/** Keep whichever copy is newer: a refetch can race with Realtime events. */
function mergeNewer<T>(map: Map<string, T>, id: string, value: T, version: (v: T) => string) {
  const current = map.get(id);
  if (current && version(current) > version(value)) return map;
  return new Map(map).set(id, value);
}

function snapshotItems(state: MonitorState): TimelineItem[] {
  return [
    ...state.jobs.map(jobItem),
    ...state.webhookEvents.map(webhookItem),
    ...state.journalEntries.map(ledgerItem),
    ...state.invoices.map(invoiceItem),
    ...state.opsActions.map(opsItem),
  ];
}

export function initialStore(state: MonitorState): MonitorStore {
  return {
    jobs: new Map(state.jobs.map((j) => [j.id, j])),
    heartbeats: new Map(state.heartbeats.map((h) => [h.workerId, h])),
    webhookEvents: new Map(state.webhookEvents.map((e) => [e.id, e])),
    timeline: addTimelineItems(new Map(), snapshotItems(state)),
    stats: state.stats,
    families: state.families,
  };
}

function reducer(store: MonitorStore, action: Action): MonitorStore {
  switch (action.type) {
    case "snapshot": {
      const { state } = action;
      let jobs = store.jobs;
      for (const j of state.jobs) jobs = mergeNewer(jobs, j.id, j, (v) => v.updatedAt);
      let heartbeats = store.heartbeats;
      for (const h of state.heartbeats)
        heartbeats = mergeNewer(heartbeats, h.workerId, h, (v) => v.lastSeenAt);
      let webhookEvents = store.webhookEvents;
      for (const e of state.webhookEvents)
        webhookEvents = mergeNewer(webhookEvents, e.id, e, (v) => v.updatedAt);
      return {
        jobs,
        heartbeats,
        webhookEvents,
        timeline: addTimelineItems(store.timeline, snapshotItems(state)),
        stats: state.stats,
        families: state.families,
      };
    }
    case "job":
      return {
        ...store,
        jobs: mergeNewer(store.jobs, action.job.id, action.job, (v) => v.updatedAt),
        timeline: addTimelineItems(store.timeline, [jobItem(action.job)]),
      };
    case "heartbeat":
      return {
        ...store,
        heartbeats: mergeNewer(
          store.heartbeats,
          action.heartbeat.workerId,
          action.heartbeat,
          (v) => v.lastSeenAt,
        ),
      };
    case "webhook":
      return {
        ...store,
        webhookEvents: mergeNewer(
          store.webhookEvents,
          action.event.id,
          action.event,
          (v) => v.updatedAt,
        ),
        timeline: addTimelineItems(store.timeline, [webhookItem(action.event)]),
      };
    case "ledger":
      return { ...store, timeline: addTimelineItems(store.timeline, [ledgerItem(action.entry)]) };
    case "invoice":
      return {
        ...store,
        timeline: addTimelineItems(store.timeline, [invoiceItem(action.invoice)]),
      };
    case "ops":
      return { ...store, timeline: addTimelineItems(store.timeline, [opsItem(action.action)]) };
  }
}

// ---------------------------------------------------------------------------------------------------------
// Realtime delivers the table's raw columns; Postgres text timestamps ("…+00:00") are normalised to ISO "…Z" so
// string comparison orders them.
const iso = (value: string) => new Date(value).toISOString();
const isoOrNull = (value: string | null) => (value ? iso(value) : null);
type Row = Record<string, unknown>;
const str = (row: Row, key: string) => String(row[key]);
const strOrNull = (row: Row, key: string) => (row[key] == null ? null : String(row[key]));

function jobFromRow(r: Row): MonitorJob {
  return {
    id: str(r, "id"),
    type: str(r, "type"),
    status: str(r, "status") as JobStatus,
    attempts: Number(r.attempts),
    maxAttempts: Number(r.max_attempts),
    runAt: iso(str(r, "run_at")),
    lastError: strOrNull(r, "last_error"),
    createdAt: iso(str(r, "created_at")),
    updatedAt: iso(str(r, "updated_at")),
    finishedAt: isoOrNull(strOrNull(r, "finished_at")),
  };
}

function heartbeatFromRow(r: Row): MonitorHeartbeat {
  return {
    workerId: str(r, "worker_id"),
    startedAt: iso(str(r, "started_at")),
    lastSeenAt: iso(str(r, "last_seen_at")),
    stoppedAt: isoOrNull(strOrNull(r, "stopped_at")),
    jobsProcessed: Number(r.jobs_processed),
    version: str(r, "version"),
  };
}

export function webhookFromRow(r: Row): MonitorWebhookEvent {
  return {
    id: str(r, "id"),
    stripeEventId: str(r, "stripe_event_id"),
    type: str(r, "type"),
    status: str(r, "status") as WebhookStatus,
    error: strOrNull(r, "error"),
    deliveries: 1 + Number(r.duplicate_count),
    receivedAt: iso(str(r, "received_at")),
    updatedAt: iso(str(r, "updated_at")),
  };
}

function ledgerFromRow(r: Row): MonitorJournalEntry {
  return {
    id: str(r, "id"),
    kind: str(r, "kind"),
    memo: strOrNull(r, "memo"),
    createdAt: iso(str(r, "created_at")),
  };
}

function invoiceFromRow(r: Row): MonitorInvoice {
  return {
    id: str(r, "id"),
    familyId: str(r, "family_id"),
    period: str(r, "period"),
    status: str(r, "status"),
    totalCents: Number(r.total_cents),
    updatedAt: iso(str(r, "updated_at")),
  };
}

function opsFromRow(r: Row): MonitorOpsAction {
  return {
    id: str(r, "id"),
    kind: str(r, "kind") as MonitorOpsAction["kind"],
    action: str(r, "action"),
    targetId: strOrNull(r, "target_id"),
    params: (r.params ?? {}) as Record<string, unknown>,
    createdAt: iso(str(r, "created_at")),
  };
}

// ---------------------------------------------------------------------------------------------------------
export type RealtimeState = "connecting" | "subscribing" | "live" | "error" | string;

/**
 * The Monitor's live data. One Realtime channel (RLS-filtered to the school) carries jobs, heartbeats, webhook
 * events, ledger entries, invoices, ops actions and chaos flags. Row changes update the lists and the timeline at
 * once; exact aggregates come from GET /api/monitor/state, refetched when Realtime joins, at most once a second
 * after relevant events, and every 10 s regardless.
 */
export function useMonitorStream(schoolId: string, initial: MonitorState) {
  const [store, dispatch] = useReducer(reducer, initial, initialStore);
  const [realtime, setRealtime] = useState<RealtimeState>("connecting");
  const refetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelled = useRef(false);

  const refetch = useCallback(async () => {
    try {
      const response = await fetch(`/api/monitor/state?schoolId=${schoolId}`, {
        cache: "no-store",
      });
      if (!response.ok || cancelled.current) return;
      dispatch({ type: "snapshot", state: (await response.json()) as MonitorState });
    } catch {
      // The next event or interval tries again.
    }
  }, [schoolId]);

  /** Trailing throttle: one refetch per window, however many events arrive. */
  const scheduleRefetch = useCallback(() => {
    if (refetchTimer.current) return;
    refetchTimer.current = setTimeout(() => {
      refetchTimer.current = null;
      void refetch();
    }, REFETCH_THROTTLE_MS);
  }, [refetch]);

  useEffect(() => {
    cancelled.current = false;
    const interval = setInterval(() => void refetch(), REFETCH_INTERVAL_MS);
    return () => {
      cancelled.current = true;
      clearInterval(interval);
      if (refetchTimer.current) clearTimeout(refetchTimer.current);
      refetchTimer.current = null;
    };
  }, [refetch]);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    let closed = false;
    const school = `school_id=eq.${schoolId}`;
    const channel = supabase.channel(`monitor:${schoolId}`);

    const on = (table: string, filter: string | undefined, handle: (row: Row) => void) =>
      channel.on(
        "postgres_changes",
        { event: "*", schema: "public", table, ...(filter ? { filter } : {}) },
        (change) => {
          if (change.eventType !== "DELETE") handle(change.new as Row);
          if (table !== "worker_heartbeats") scheduleRefetch();
        },
      );

    on("jobs", school, (r) => dispatch({ type: "job", job: jobFromRow(r) }));
    on("worker_heartbeats", undefined, (r) =>
      dispatch({ type: "heartbeat", heartbeat: heartbeatFromRow(r) }),
    );
    on("webhook_events", school, (r) => dispatch({ type: "webhook", event: webhookFromRow(r) }));
    on("journal_entries", school, (r) => dispatch({ type: "ledger", entry: ledgerFromRow(r) }));
    on("invoices", school, (r) => dispatch({ type: "invoice", invoice: invoiceFromRow(r) }));
    on("ops_actions", school, (r) => dispatch({ type: "ops", action: opsFromRow(r) }));
    // Flags only matter through the aggregates (deletes carry no columns under RLS anyway).
    on("chaos_flags", school, () => undefined);

    // SUBSCRIBED means the channel joined; postgres_changes only flow once the server sends this system message.
    // Events before it are lost, so mark the view live and resync only then.
    channel.on("system", {}, (payload: { extension?: string; status?: string }) => {
      if (payload.extension !== "postgres_changes") return;
      if (payload.status === "ok") {
        void refetch().then(() => {
          if (!closed) setRealtime("live");
        });
      } else {
        setRealtime("error");
      }
    });

    // Realtime applies RLS with the signed-in user's token.
    void supabase.realtime.setAuth().then(() => {
      if (closed) return;
      channel.subscribe((status) => {
        if (status !== "SUBSCRIBED") setRealtime(status.toLowerCase());
        else setRealtime((current) => (current === "live" ? current : "subscribing"));
      });
    });

    return () => {
      closed = true;
      void supabase.removeChannel(channel);
    };
  }, [schoolId, refetch, scheduleRefetch]);

  return { store, realtime, refetch };
}

/** A ticking clock for countdowns; null until mounted, so server and client render the same markup. */
export function useNow(intervalMs = 1_000): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, intervalMs);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [intervalMs]);
  return now;
}
