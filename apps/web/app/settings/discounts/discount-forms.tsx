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

export function CreateDiscountForm() {
  const router = useRouter();
  const hydrated = useHydrated();
  const [form, setForm] = useState({
    name: "",
    kind: "percent",
    value: "",
    scope: "manual",
    appliesFromChild: "2",
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    let value: number;
    try {
      // Percent "12.5" -> 1250 basis points and dollars "12.5" -> 1250 cents: both are "two decimals, as integer".
      value = parseUsdToCents(form.value);
    } catch (e) {
      return setError(e instanceof Error ? e.message : "Invalid value");
    }
    setPending(true);
    setError(null);
    const result = await sendJson("POST", "/api/discounts", {
      name: form.name,
      kind: form.kind,
      value,
      scope: form.scope,
      appliesFromChild: form.scope === "sibling" ? Number(form.appliesFromChild) : null,
    });
    setPending(false);
    if (!result.ok) return setError(result.error);
    setForm((f) => ({ ...f, name: "", value: "" }));
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className={labelClass}>
          Name
          <input
            value={form.name}
            onChange={set("name")}
            required
            maxLength={100}
            className={`${inputClass} w-56`}
          />
        </label>
        <label className={labelClass}>
          Kind
          <select value={form.kind} onChange={set("kind")} className={inputClass}>
            <option value="percent">Percent of tuition</option>
            <option value="fixed">Fixed amount</option>
          </select>
        </label>
        <label className={labelClass}>
          {form.kind === "percent" ? "Percent" : "Amount (USD)"}
          <input
            value={form.value}
            onChange={set("value")}
            inputMode="decimal"
            placeholder={form.kind === "percent" ? "10" : "100.00"}
            required
            className={`${inputClass} w-28`}
          />
        </label>
        <label className={labelClass}>
          Scope
          <select value={form.scope} onChange={set("scope")} className={inputClass}>
            <option value="manual">Manual</option>
            <option value="scholarship">Scholarship</option>
            <option value="sibling">Sibling</option>
          </select>
        </label>
        {form.scope === "sibling" ? (
          <label className={labelClass}>
            From child #
            <input
              type="number"
              min={2}
              max={10}
              value={form.appliesFromChild}
              onChange={set("appliesFromChild")}
              className={`${inputClass} w-20`}
            />
          </label>
        ) : null}
        <button type="submit" disabled={!hydrated || pending} className={primaryButton}>
          {pending ? "Creating…" : "Create discount"}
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

export function ToggleDiscountButton({
  id,
  name,
  active,
}: {
  id: string;
  name: string;
  active: boolean;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="flex flex-col items-end gap-1">
      <button
        type="button"
        disabled={!hydrated || pending}
        className={secondaryButton}
        aria-label={`${active ? "Deactivate" : "Activate"} ${name}`}
        onClick={async () => {
          setPending(true);
          const result = await sendJson("PATCH", `/api/discounts/${id}`, { active: !active });
          setPending(false);
          if (!result.ok) return setError(result.error);
          router.refresh();
        }}
      >
        {active ? "Deactivate" : "Activate"}
      </button>
      {error ? (
        <span role="alert" className="text-xs text-red-700">
          {error}
        </span>
      ) : null}
    </span>
  );
}
