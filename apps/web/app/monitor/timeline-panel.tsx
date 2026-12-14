"use client";

import { formatUsd } from "@tbs/core";
import { useMemo, useState, type ReactNode } from "react";
import { formatClock } from "./format";
import { JOB_TONE } from "./queue-panels";
import { compareItems, type TimelineItem, type TimelineSource } from "./timeline";
import type { MonitorFamily, MonitorOpsAction } from "./types";
import { Dot, Panel, type Tone } from "./ui";

const FILTERS: { source: TimelineSource; label: string }[] = [
  { source: "job", label: "Jobs" },
  { source: "webhook", label: "Webhooks" },
  { source: "ledger", label: "Ledger" },
  { source: "invoice", label: "Invoices" },
  { source: "chaos", label: "⚡ Chaos & ops" },
];

const INVOICE_TONE: Record<string, Tone> = {
  open: "idle",
  paid: "ok",
  past_due: "bad",
  void: "idle",
};

const FLAG_LABEL: Record<string, string> = {
  delay_webhooks: "webhook delay",
  kill_next_charge: "kill next charge",
  email_outage: "email outage",
};

/** Human wording of an ops action, e.g. "⚡ Declined card · Hughes family". */
export function describeOps(a: MonitorOpsAction): string {
  const p = a.params;
  const family = typeof p.family === "string" ? ` · ${p.family}` : "";
  switch (a.action) {
    case "decline_card":
      return `⚡ Card set to always decline${family}`;
    case "restore_card":
      return `⚡ Card restored${family}`;
    case "duplicate_webhook":
      return `⚡ Duplicate webhook sent · ${String(p.stripeEventId ?? "")}`;
    case "delay_webhooks":
      return `⚡ Webhooks delayed ${String(p.seconds)} s`;
    case "kill_next_charge":
      return "⚡ Next charge will kill the worker";
    case "email_outage":
      return `⚡ Email provider outage for ${String(p.minutes)} min`;
    case "retry_job":
      return `↻ Dead job retried by staff · ${String(p.type ?? "")}`;
    default:
      if (a.action.startsWith("clear_"))
        return `⚡ Cleared ${FLAG_LABEL[a.action.slice(6)] ?? a.action.slice(6)}`;
      return `${a.kind === "chaos" ? "⚡ " : ""}${a.action}`;
  }
}

interface Row {
  tone: Tone;
  status: string;
  text: ReactNode;
  detail?: string | null;
}

function describe(item: TimelineItem, familyNames: Map<string, string>): Row {
  switch (item.source) {
    case "job": {
      const j = item.job;
      const retrying = j.status === "queued" && j.attempts > 0;
      return {
        tone: retrying ? "warn" : JOB_TONE[j.status],
        status: j.status,
        text: (
          <>
            <span className="font-mono text-xs">{j.type}</span> →{" "}
            {retrying
              ? `retry scheduled (attempt ${j.attempts}/${j.maxAttempts} failed)`
              : j.status}
            {j.status === "running" && j.attempts > 1 ? ` · attempt ${j.attempts}` : ""}
          </>
        ),
        detail: j.status === "succeeded" ? null : j.lastError,
      };
    }
    case "webhook": {
      const e = item.event;
      const duplicate = e.deliveries > 1;
      return {
        tone: duplicate
          ? "warn"
          : e.status === "processed"
            ? "ok"
            : e.status === "failed"
              ? "bad"
              : e.status === "received"
                ? "running"
                : "idle",
        status: duplicate ? "duplicate" : e.status,
        text: (
          <>
            Webhook <span className="font-mono text-xs">{e.type}</span>{" "}
            {duplicate
              ? `redelivered (×${e.deliveries}) · ignored`
              : e.status === "received"
                ? "received"
                : e.status}
          </>
        ),
        detail: duplicate ? e.stripeEventId : e.error,
      };
    }
    case "ledger":
      return {
        tone: "ok",
        status: item.entry.kind,
        text: <>Ledger entry · {item.entry.kind}</>,
        detail: item.entry.memo,
      };
    case "invoice": {
      const i = item.invoice;
      return {
        tone: INVOICE_TONE[i.status] ?? "idle",
        status: i.status,
        text: (
          <>
            Invoice {i.period} · {familyNames.get(i.familyId) ?? "family"} ·{" "}
            {formatUsd(i.totalCents)} →{" "}
            <span className="font-medium">{i.status.replace("_", " ")}</span>
          </>
        ),
      };
    }
    case "chaos":
      return {
        tone: item.action.kind === "chaos" ? "chaos" : "idle",
        status: item.action.action,
        text: <span className="font-medium">{describeOps(item.action)}</span>,
      };
  }
}

export function TimelinePanel({
  items,
  families,
  mounted,
}: {
  items: Map<string, TimelineItem>;
  families: MonitorFamily[];
  mounted: boolean;
}) {
  const [hidden, setHidden] = useState<Set<TimelineSource>>(() => new Set());
  const familyNames = useMemo(() => new Map(families.map((f) => [f.id, f.name])), [families]);
  const rows = useMemo(
    () => [...items.values()].filter((i) => !hidden.has(i.source)).sort(compareItems),
    [items, hidden],
  );

  function toggle(source: TimelineSource) {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(source)) next.delete(source);
      else next.add(source);
      return next;
    });
  }

  return (
    <Panel
      title="Event timeline"
      aside={
        <span
          className="flex flex-wrap justify-end gap-1"
          role="group"
          aria-label="Timeline filters"
        >
          {FILTERS.map((f) => (
            <button
              key={f.source}
              type="button"
              aria-pressed={!hidden.has(f.source)}
              onClick={() => toggle(f.source)}
              className={`rounded-full border px-2 py-0.5 ${
                hidden.has(f.source)
                  ? "border-slate-200 text-slate-400 line-through"
                  : "border-slate-300 bg-slate-50 text-slate-700"
              }`}
            >
              {f.label}
            </button>
          ))}
        </span>
      }
      className="h-[34rem]"
      bodyClassName="overflow-y-auto px-0 py-0"
    >
      {rows.length === 0 ? (
        <p className="px-4 py-3 text-sm text-slate-500">
          Nothing yet. Run billing or enqueue demo jobs.
        </p>
      ) : (
        <ol className="divide-y divide-slate-100 text-sm">
          {rows.map((item) => {
            const row = describe(item, familyNames);
            return (
              <li
                key={item.key}
                data-testid="timeline-item"
                data-source={item.source}
                data-status={row.status}
                className={`flex gap-3 px-4 py-1.5 ${item.source === "chaos" ? "bg-violet-50/60" : ""}`}
              >
                <span className="w-[5.5rem] shrink-0 whitespace-nowrap pt-0.5 text-xs tabular-nums text-slate-500">
                  {mounted ? formatClock(item.at) : ""}
                </span>
                <span className="pt-1.5">
                  <Dot tone={row.tone} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{row.text}</span>
                  {row.detail ? (
                    <span className="block truncate text-xs text-slate-500" title={row.detail}>
                      {row.detail}
                    </span>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </Panel>
  );
}
