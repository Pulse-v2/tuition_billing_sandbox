"use client";

import { parseUsdToCents } from "@tbs/core";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import {
  errorClass,
  inputClass,
  labelClass,
  primaryButton,
  secondaryButton,
} from "@/components/form-styles";
import { useHydrated } from "@/components/use-hydrated";
import { sendJson } from "@/components/send-json";

function toCents(amount: string): { cents: number } | { error: string } {
  try {
    return { cents: parseUsdToCents(amount) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Invalid amount" };
  }
}

export function CreateFeePlanForm() {
  const router = useRouter();
  const hydrated = useHydrated();
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = toCents(amount);
    if ("error" in parsed) return setError(parsed.error);
    setPending(true);
    setError(null);
    const result = await sendJson("POST", "/api/fee-plans", { name, amountCents: parsed.cents });
    setPending(false);
    if (!result.ok) return setError(result.error);
    setName("");
    setAmount("");
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className={labelClass}>
          Plan name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={100}
            className={`${inputClass} w-64`}
          />
        </label>
        <label className={labelClass}>
          Monthly amount (USD)
          <input
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
            placeholder="1,250.00"
            required
            className={`${inputClass} w-36`}
          />
        </label>
        <button type="submit" disabled={!hydrated || pending} className={primaryButton}>
          {pending ? "Creating…" : "Create fee plan"}
        </button>
      </div>
      {error ? (
        <p role="alert" className={errorClass}>
          {error}
        </p>
      ) : null}
    </form>
  );
}

export function FeePlanRowActions({
  id,
  name,
  amount,
  active,
}: {
  id: string;
  name: string;
  amount: string;
  active: boolean;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(amount);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function patch(body: Record<string, unknown>) {
    setPending(true);
    setError(null);
    const result = await sendJson("PATCH", `/api/fee-plans/${id}`, body);
    setPending(false);
    if (!result.ok) return setError(result.error);
    setEditing(false);
    router.refresh();
  }

  return (
    <span className="flex flex-col items-end gap-1">
      <span className="flex items-center justify-end gap-2">
        {editing ? (
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const parsed = toCents(value);
              if ("error" in parsed) return setError(parsed.error);
              void patch({ amountCents: parsed.cents });
            }}
          >
            <input
              aria-label={`New amount for ${name}`}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className={`${inputClass} w-28`}
            />
            <button type="submit" disabled={!hydrated || pending} className={secondaryButton}>
              Save
            </button>
          </form>
        ) : (
          <button
            type="button"
            className={secondaryButton}
            disabled={!hydrated}
            onClick={() => setEditing(true)}
            aria-label={`Edit amount of ${name}`}
          >
            Edit amount
          </button>
        )}
        <button
          type="button"
          disabled={!hydrated || pending}
          className={secondaryButton}
          onClick={() => patch({ active: !active })}
          aria-label={`${active ? "Deactivate" : "Activate"} ${name}`}
        >
          {active ? "Deactivate" : "Activate"}
        </button>
      </span>
      {error ? (
        <span role="alert" className="text-xs text-red-700">
          {error}
        </span>
      ) : null}
    </span>
  );
}
