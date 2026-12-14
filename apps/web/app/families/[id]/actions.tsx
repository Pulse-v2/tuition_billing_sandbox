"use client";

import { parseUsdToCents } from "@tbs/core";
import { useRouter } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";
import {
  errorClass,
  inputClass,
  labelClass,
  noticeClass,
  primaryButton,
  secondaryButton,
} from "@/components/form-styles";
import { useHydrated } from "@/components/use-hydrated";
import { sendJson } from "@/components/send-json";

/** Run one API call, then re-render the server page so balances, statement and audit show the change. */
function useAction() {
  const router = useRouter();
  const hydrated = useHydrated();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function run(
    method: "POST" | "PATCH" | "DELETE",
    url: string,
    body: unknown,
    success: string,
  ): Promise<boolean> {
    setPending(true);
    setError(null);
    setNotice(null);
    const result = await sendJson(method, url, body);
    setPending(false);
    if (!result.ok) {
      setError(result.error);
      return false;
    }
    setNotice(success);
    router.refresh();
    return true;
  }

  const feedback: ReactNode = (
    <>
      {error ? (
        <p role="alert" className={errorClass}>
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className={noticeClass}>
          {notice}
        </p>
      ) : null}
    </>
  );
  return { run, pending, hydrated, setError, feedback };
}

export function AdjustmentForm({ familyId }: { familyId: string }) {
  const { run, pending, hydrated, setError, feedback } = useAction();
  const [kind, setKind] = useState("credit");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    let amountCents: number;
    try {
      amountCents = parseUsdToCents(amount);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invalid amount");
      return;
    }
    const ok = await run(
      "POST",
      `/api/families/${familyId}/adjustments`,
      { kind, amountCents, reason },
      "Adjustment posted to the ledger.",
    );
    if (ok) {
      setAmount("");
      setReason("");
    }
  }

  return (
    <form onSubmit={submit} aria-label="Manual adjustment" className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-3">
        <label className={labelClass}>
          Type
          <select value={kind} onChange={(e) => setKind(e.target.value)} className={inputClass}>
            <option value="credit">Credit (lowers balance)</option>
            <option value="write_off">Write-off (lowers balance)</option>
            <option value="debit">Extra charge (raises balance)</option>
          </select>
        </label>
        <label className={labelClass}>
          Amount (USD)
          <input
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
            placeholder="50.00"
            required
            className={`${inputClass} w-32`}
          />
        </label>
      </div>
      <label className={labelClass}>
        Reason (required, kept in the ledger and audit log)
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          required
          minLength={3}
          maxLength={500}
          rows={2}
          className={inputClass}
        />
      </label>
      <div>
        <button type="submit" disabled={!hydrated || pending} className={primaryButton}>
          {pending ? "Posting…" : "Post adjustment"}
        </button>
      </div>
      {feedback}
    </form>
  );
}

export interface PlanOption {
  id: string;
  label: string;
}

export function AddStudentForm({
  familyId,
  plans,
  today,
}: {
  familyId: string;
  plans: PlanOption[];
  today: string;
}) {
  const { run, pending, hydrated, feedback } = useAction();
  const [form, setForm] = useState({
    firstName: "",
    lastName: "",
    grade: "K",
    feePlanId: "",
    startsOn: today,
  });
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = {
      firstName: form.firstName,
      lastName: form.lastName,
      grade: form.grade,
      ...(form.feePlanId ? { feePlanId: form.feePlanId, startsOn: form.startsOn } : {}),
    };
    const ok = await run("POST", `/api/families/${familyId}/students`, body, "Student added.");
    if (ok) setForm((f) => ({ ...f, firstName: "", feePlanId: "" }));
  }

  return (
    <form onSubmit={submit} aria-label="Add student" className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-3">
        <label className={labelClass}>
          First name
          <input
            value={form.firstName}
            onChange={set("firstName")}
            required
            className={`${inputClass} w-36`}
          />
        </label>
        <label className={labelClass}>
          Last name
          <input
            value={form.lastName}
            onChange={set("lastName")}
            required
            className={`${inputClass} w-36`}
          />
        </label>
        <label className={labelClass}>
          Grade
          <select value={form.grade} onChange={set("grade")} className={inputClass}>
            {["K", ...Array.from({ length: 12 }, (_, i) => String(i + 1))].map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          Fee plan
          <select value={form.feePlanId} onChange={set("feePlanId")} className={inputClass}>
            <option value="">No enrollment yet</option>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        {form.feePlanId ? (
          <label className={labelClass}>
            Starts on
            <input
              type="date"
              value={form.startsOn}
              onChange={set("startsOn")}
              required
              className={inputClass}
            />
          </label>
        ) : null}
      </div>
      <div>
        <button type="submit" disabled={!hydrated || pending} className={primaryButton}>
          {pending ? "Adding…" : "Add student"}
        </button>
      </div>
      {feedback}
    </form>
  );
}

export function ChangePlanForm({
  familyId,
  studentId,
  studentName,
  plans,
  today,
}: {
  familyId: string;
  studentId: string;
  studentName: string;
  plans: PlanOption[];
  today: string;
}) {
  const { run, pending, hydrated, feedback } = useAction();
  const [feePlanId, setFeePlanId] = useState("");
  const [effectiveOn, setEffectiveOn] = useState(today);

  return (
    <form
      aria-label={`Change fee plan for ${studentName}`}
      className="flex flex-col gap-2"
      onSubmit={async (event) => {
        event.preventDefault();
        await run(
          "POST",
          `/api/families/${familyId}/enrollments`,
          { studentId, feePlanId, effectiveOn },
          "Fee plan changed.",
        );
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <label className={labelClass}>
          New plan
          <select
            value={feePlanId}
            onChange={(e) => setFeePlanId(e.target.value)}
            className={inputClass}
          >
            <option value="" disabled>
              Choose a plan
            </option>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          From
          <input
            type="date"
            value={effectiveOn}
            onChange={(e) => setEffectiveOn(e.target.value)}
            className={inputClass}
          />
        </label>
        <button
          type="submit"
          disabled={!hydrated || pending || !feePlanId}
          className={secondaryButton}
        >
          {pending ? "Saving…" : "Change plan"}
        </button>
      </div>
      {feedback}
    </form>
  );
}

export function ApplyDiscountForm({
  familyId,
  discounts,
  students,
}: {
  familyId: string;
  discounts: PlanOption[];
  students: PlanOption[];
}) {
  const { run, pending, hydrated, feedback } = useAction();
  const [discountId, setDiscountId] = useState(discounts[0]?.id ?? "");
  const [studentId, setStudentId] = useState("");

  return (
    <form
      aria-label="Apply discount"
      className="flex flex-col gap-2"
      onSubmit={async (event) => {
        event.preventDefault();
        await run(
          "POST",
          `/api/families/${familyId}/discounts`,
          { discountId, ...(studentId ? { studentId } : {}) },
          "Discount applied. It is used from the next billing run.",
        );
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <label className={labelClass}>
          Discount
          <select
            value={discountId}
            onChange={(e) => setDiscountId(e.target.value)}
            className={inputClass}
          >
            {discounts.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          Applies to
          <select
            value={studentId}
            onChange={(e) => setStudentId(e.target.value)}
            className={inputClass}
          >
            <option value="">Whole family</option>
            {students.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          disabled={!hydrated || pending || !discountId}
          className={secondaryButton}
        >
          {pending ? "Applying…" : "Apply discount"}
        </button>
      </div>
      {feedback}
    </form>
  );
}

export function RemoveDiscountButton({
  familyId,
  discountId,
  studentId,
  label,
}: {
  familyId: string;
  discountId: string;
  studentId: string | null;
  label: string;
}) {
  const { run, pending, hydrated, feedback } = useAction();
  const query = studentId ? `?studentId=${studentId}` : "";
  return (
    <span className="flex flex-col items-end gap-1">
      <button
        type="button"
        disabled={!hydrated || pending}
        aria-label={`Remove ${label}`}
        className="text-xs text-red-700 underline underline-offset-2 disabled:opacity-60"
        onClick={() =>
          run(
            "DELETE",
            `/api/families/${familyId}/discounts/${discountId}${query}`,
            undefined,
            "Removed.",
          )
        }
      >
        Remove
      </button>
      {feedback}
    </span>
  );
}

export function RetryChargeButton({ invoiceId, period }: { invoiceId: string; period: string }) {
  const { run, pending, hydrated, feedback } = useAction();
  return (
    <span className="flex flex-col items-end gap-1">
      <button
        type="button"
        disabled={!hydrated || pending}
        aria-label={`Retry charge now for ${period}`}
        className={secondaryButton}
        onClick={() =>
          run("POST", `/api/invoices/${invoiceId}/charge`, undefined, "Charge queued.")
        }
      >
        {pending ? "Queuing…" : "Retry charge now"}
      </button>
      {feedback}
    </span>
  );
}
