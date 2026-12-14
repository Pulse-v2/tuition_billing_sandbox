"use client";

import { useState } from "react";
import { formatCountdown } from "./format";
import type { MonitorFamily, MonitorFlag } from "./types";
import { Badge, Panel } from "./ui";

type ChaosRequest =
  | { action: "set_card"; familyId: string; card: "decline" | "visa" }
  | { action: "duplicate_webhook" }
  | { action: "delay_webhooks"; seconds: number }
  | { action: "kill_next_charge" }
  | { action: "email_outage"; minutes: number }
  | { action: "clear_flag"; key: MonitorFlag["key"] };

const CARD_LABEL: Record<MonitorFamily["card"], string> = {
  decline: "card declines",
  visa: "card ok",
  other: "card on file",
  none: "no card",
};

const button = "rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-50 whitespace-nowrap";
const primary = `${button} bg-violet-700 text-white hover:bg-violet-800`;
const secondary = `${button} border border-slate-300 bg-white hover:bg-slate-50`;

/**
 * Break things on purpose (admins, CHAOS_ENABLED=true). Each button is one POST /api/monitor/chaos; every action is
 * audited and shows on the timeline with ⚡. Flags switch themselves off after 15 minutes.
 */
export function ChaosPanel({
  families,
  flags,
  now,
  onChanged,
}: {
  families: MonitorFamily[];
  flags: MonitorFlag[];
  now: number | null;
  onChanged: () => void;
}) {
  const [familyId, setFamilyId] = useState(
    () => (families.find((f) => f.name === "Hughes family") ?? families[0])?.id ?? "",
  );
  const [seconds, setSeconds] = useState(20);
  const [minutes, setMinutes] = useState(5);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const flag = (key: MonitorFlag["key"]) => flags.find((f) => f.key === key);
  const family = families.find((f) => f.id === familyId);

  async function send(request: ChaosRequest, done: (body: Record<string, unknown>) => string) {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/monitor/chaos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      });
      const body = (await response.json()) as Record<string, unknown>;
      setMessage(response.ok ? done(body) : String(body.message ?? "Request failed"));
      onChanged();
    } catch {
      setMessage("Network error");
    } finally {
      setBusy(false);
    }
  }

  function flagState(flagKey: MonitorFlag["key"], label: string) {
    const active = flag(flagKey);
    return (
      <span
        className="flex h-7 items-center gap-2 text-xs"
        data-testid={`flag-${flagKey}`}
        data-active={!!active}
      >
        {active ? (
          <>
            <Badge tone="chaos">⚡ {label}</Badge>
            <span className="tabular-nums text-slate-500">
              {active.expiresAt && now !== null
                ? `off ${formatCountdown(active.expiresAt, now)}`
                : ""}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void send({ action: "clear_flag", key: flagKey }, () => `Cleared: ${label}`)
              }
              className="text-slate-600 underline hover:text-slate-900 disabled:opacity-50"
            >
              Clear
            </button>
          </>
        ) : (
          <span className="text-slate-400">off</span>
        )}
      </span>
    );
  }

  const delay = flag("delay_webhooks");
  const outage = flag("email_outage");

  return (
    <Panel
      title="⚡ Chaos panel"
      label="Chaos"
      aside={
        message ? (
          <span role="status" className="text-slate-700">
            {message}
          </span>
        ) : (
          "admin only · audited"
        )
      }
      className="border-violet-200"
    >
      <div className="grid gap-x-8 gap-y-4 md:grid-cols-2 xl:grid-cols-3">
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600">Decline next charge</span>
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="chaos-family">
              Family
            </label>
            <select
              id="chaos-family"
              value={familyId}
              onChange={(e) => setFamilyId(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm"
            >
              {families.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={busy || !family}
              className={primary}
              onClick={() =>
                void send(
                  { action: "set_card", familyId, card: "decline" },
                  () => `${family?.name}: card will decline`,
                )
              }
            >
              Decline card
            </button>
            <button
              type="button"
              disabled={busy || !family}
              className={secondary}
              onClick={() =>
                void send(
                  { action: "set_card", familyId, card: "visa" },
                  () => `${family?.name}: card restored`,
                )
              }
            >
              Restore card
            </button>
          </div>
          <span
            className="h-7 text-xs text-slate-500"
            data-testid="family-card"
            data-card={family?.card}
          >
            {family ? `${family.name}: ${CARD_LABEL[family.card]}` : ""}
          </span>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600">Delay webhooks</span>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-sm">
              <input
                type="number"
                min={1}
                max={600}
                value={seconds}
                onChange={(e) => setSeconds(Number(e.target.value))}
                className="w-20 rounded-md border border-slate-300 px-2 py-1.5 tabular-nums"
                aria-label="Delay in seconds"
              />
              s
            </label>
            <button
              type="button"
              disabled={busy || !(seconds >= 1 && seconds <= 600)}
              className={primary}
              onClick={() =>
                void send(
                  { action: "delay_webhooks", seconds: Math.round(seconds) },
                  () => `Webhooks held for ${Math.round(seconds)} s`,
                )
              }
            >
              {delay ? "Update delay" : "Delay webhooks"}
            </button>
          </div>
          {flagState("delay_webhooks", delay ? `held ${String(delay.params.seconds)} s` : "")}
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600">Webhook redelivery</span>
          <div>
            <button
              type="button"
              disabled={busy}
              className={primary}
              onClick={() =>
                void send(
                  { action: "duplicate_webhook" },
                  (b) =>
                    `Re-sent ${String(b.stripeEventId)} (${b.duplicate ? "duplicate, ignored" : "new"})`,
                )
              }
            >
              Send duplicate webhook
            </button>
          </div>
          <span className="h-7 text-xs text-slate-500">Re-sends the latest processed event</span>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600">Kill worker mid-job</span>
          <div>
            <button
              type="button"
              disabled={busy}
              className={primary}
              onClick={() =>
                void send(
                  { action: "kill_next_charge" },
                  () => "Armed: the next card charge kills its worker",
                )
              }
            >
              Kill next charge
            </button>
          </div>
          {flagState("kill_next_charge", "armed")}
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600">Email provider outage</span>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-sm">
              <input
                type="number"
                min={1}
                max={120}
                value={minutes}
                onChange={(e) => setMinutes(Number(e.target.value))}
                className="w-20 rounded-md border border-slate-300 px-2 py-1.5 tabular-nums"
                aria-label="Outage in minutes"
              />
              min
            </label>
            <button
              type="button"
              disabled={busy || !(minutes >= 1 && minutes <= 120)}
              className={primary}
              onClick={() =>
                void send(
                  { action: "email_outage", minutes: Math.round(minutes) },
                  () =>
                    `Email outage for ${Math.round(minutes)} min: emails retry until it ends (see Mailbox)`,
                )
              }
            >
              Start outage
            </button>
          </div>
          {flagState("email_outage", outage ? "email down" : "")}
        </div>
      </div>
    </Panel>
  );
}
