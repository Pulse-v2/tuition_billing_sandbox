"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { inputClass, secondaryButton } from "./form-styles";
import { sendJson } from "./send-json";
import { useAutoRefresh } from "./use-auto-refresh";
import { useHydrated } from "./use-hydrated";

/**
 * Month picker + "Generate statement". The PDF is made by the worker; while a statement job is pending the page
 * re-renders every 1.5 s, so the new link appears on its own.
 */
export function GenerateStatement({
  url,
  max,
  pendingPeriods,
}: {
  url: string;
  max: string;
  pendingPeriods: string[];
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [period, setPeriod] = useState(max);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = pendingPeriods.length > 0;

  useAutoRefresh(pending, 1_500);

  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError(null);
        const result = await sendJson("POST", url, { period });
        setBusy(false);
        if (!result.ok) return setError(result.error);
        router.refresh();
      }}
    >
      <label className="flex flex-col gap-1 text-sm font-medium">
        Statement month
        <input
          type="month"
          className={inputClass}
          value={period}
          max={max}
          required
          onChange={(e) => setPeriod(e.target.value)}
        />
      </label>
      <button type="submit" className={secondaryButton} disabled={!hydrated || busy}>
        {busy ? "Requesting…" : "Generate statement"}
      </button>
      {pending ? (
        <span role="status" className="text-sm text-blue-800">
          Generating {pendingPeriods.join(", ")}…
        </span>
      ) : null}
      {error ? (
        <span role="alert" className="text-sm text-red-700">
          {error}
        </span>
      ) : null}
    </form>
  );
}
