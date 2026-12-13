"use client";

import { formatUsd, type Period } from "@tbs/core";
import { useState } from "react";

interface Summary {
  period: Period;
  created: number;
  skipped: number;
  noCharges: number;
  failed: { familyId: string; error: string }[];
  totalBilledCents: number;
}

export function BillingForm({ defaultPeriod }: { defaultPeriod: Period }) {
  const [period, setPeriod] = useState(defaultPeriod);
  const [pending, setPending] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/billing/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ period }),
      });
      const body = await response.json();
      if (!response.ok) {
        setSummary(null);
        setError(body.message ?? `Request failed (${response.status})`);
      } else {
        setSummary(body as Summary);
      }
    } catch {
      setError("Network error — is the dev server running?");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <form onSubmit={run} className="flex items-end gap-3">
        <label className="flex flex-col gap-1 text-sm font-medium">
          Billing period
          <input
            type="month"
            name="period"
            required
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            className="rounded-md border border-slate-300 px-3 py-2 font-normal"
          />
        </label>
        <button
          type="submit"
          disabled={pending || !period}
          className="rounded-md bg-slate-900 px-4 py-2 font-medium text-white disabled:opacity-60"
        >
          {pending ? "Running…" : "Run billing"}
        </button>
      </form>

      {error ? (
        <p
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </p>
      ) : null}

      {summary ? (
        <section
          aria-label="Billing result"
          className="rounded-lg border border-slate-200 bg-white p-5"
        >
          <h2 className="mb-3 font-semibold">Result for {summary.period}</h2>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
            <Stat label="Invoices created" value={summary.created} testId="created" />
            <Stat label="Skipped (already billed)" value={summary.skipped} testId="skipped" />
            <Stat label="No charges" value={summary.noCharges} testId="no-charges" />
            <Stat label="Total billed" value={formatUsd(summary.totalBilledCents)} testId="total" />
          </dl>
          {summary.failed.length > 0 ? (
            <p className="mt-3 text-sm text-red-700">
              {summary.failed.length} family invoice(s) failed — check the logs.
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function Stat({ label, value, testId }: { label: string; value: string | number; testId: string }) {
  return (
    <div>
      <dt className="text-slate-500">{label}</dt>
      <dd className="text-xl font-semibold tabular-nums" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}
