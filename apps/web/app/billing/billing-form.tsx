"use client";

import { formatUsd, type Period } from "@tbs/core";
import { useState } from "react";
import { useHydrated } from "@/components/use-hydrated";

interface Summary {
  period: Period;
  created: number;
  skipped: number;
  noCharges: number;
  failed: { familyId: string; error: string }[];
  totalBilledCents: number;
}

interface JobView {
  status: "queued" | "running" | "succeeded" | "failed" | "dead";
  attempts: number;
  lastError: string | null;
  result: Summary | null;
}

const POLL_MS = 500;
const POLL_TIMEOUT_MS = 120_000;

/** Poll the job until it finishes (the worker runs it). */
async function waitForJob(
  jobId: string,
  onStatus: (status: JobView["status"]) => void,
): Promise<JobView> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const response = await fetch(`/api/jobs/${jobId}`, { cache: "no-store" });
    const body = await response.json();
    if (!response.ok) throw new Error(body.message ?? `Request failed (${response.status})`);
    const job = body as JobView;
    onStatus(job.status);
    if (job.status !== "queued" && job.status !== "running") return job;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error("Still waiting for the worker — is it running? Check the Monitor.");
}

export function BillingForm({ defaultPeriod }: { defaultPeriod: Period }) {
  const [period, setPeriod] = useState(defaultPeriod);
  const hydrated = useHydrated();
  const [pending, setPending] = useState(false);
  const [jobStatus, setJobStatus] = useState<string | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    setJobStatus(null);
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
        return;
      }
      setJobStatus("queued");
      const job = await waitForJob((body as { jobId: string }).jobId, setJobStatus);
      if (job.status === "succeeded" && job.result) {
        setSummary(job.result);
      } else {
        setSummary(null);
        setError(
          `Billing job ${job.status} after ${job.attempts} attempt(s)${job.lastError ? `: ${job.lastError}` : ""}`,
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Network error — is the dev server running?");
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
          disabled={!hydrated || pending || !period}
          className="rounded-md bg-slate-900 px-4 py-2 font-medium text-white disabled:opacity-60"
        >
          {pending ? (jobStatus === "running" ? "Running…" : "Queued…") : "Run billing"}
        </button>
      </form>

      {pending && jobStatus ? (
        <p className="text-sm text-slate-600" data-testid="job-status">
          Billing job {jobStatus}…
        </p>
      ) : null}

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
