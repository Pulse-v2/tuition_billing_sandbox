"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import {
  errorClass,
  inputClass,
  labelClass,
  noticeClass,
  primaryButton,
} from "@/components/form-styles";
import { useHydrated } from "@/components/use-hydrated";
import { sendJson } from "@/components/send-json";

// Stripe.js is only downloaded in real Stripe mode.
const StripeCardForm = dynamic(() => import("./stripe-card-form").then((m) => m.StripeCardForm), {
  ssr: false,
  loading: () => <p className="text-sm text-slate-500">Loading secure card form…</p>,
});

export function UpdateCard({
  mode,
  publishableKey,
}: {
  mode: "stripe" | "fake" | null;
  publishableKey: string | null;
}) {
  if (mode === "stripe" && publishableKey)
    return <StripeCardForm publishableKey={publishableKey} />;
  if (mode === "fake") return <FakeCardForm />;
  return <p className="text-sm text-slate-500">Card updates are not available on this server.</p>;
}

/**
 * Sandbox card form (STRIPE_FAKE mode, no Stripe account): accepts Stripe's test card numbers only. Real card data
 * must never be typed here; in real mode the Stripe Payment Element replaces this form.
 */
function FakeCardForm() {
  const router = useRouter();
  const hydrated = useHydrated();
  const [cardNumber, setCardNumber] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    setNotice(null);
    const result = await sendJson("POST", "/api/portal/card", { cardNumber });
    setPending(false);
    if (!result.ok) return setError(result.error);
    setCardNumber("");
    setNotice("Card updated. It will be used for future charges.");
    router.refresh();
  }

  return (
    <form onSubmit={submit} aria-label="Update card" className="flex flex-col gap-3">
      <label className={labelClass}>
        Card number
        <input
          value={cardNumber}
          onChange={(e) => setCardNumber(e.target.value)}
          inputMode="numeric"
          autoComplete="off"
          placeholder="4242 4242 4242 4242"
          required
          maxLength={23}
          className={`${inputClass} font-mono`}
        />
      </label>
      <p className="text-xs text-slate-500">
        Sandbox mode: use Stripe test card 4242 4242 4242 4242 (or 4000 0000 0000 0341 to simulate
        declines).
      </p>
      <div>
        <button type="submit" disabled={!hydrated || pending} className={primaryButton}>
          {pending ? "Saving…" : "Save card"}
        </button>
      </div>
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
    </form>
  );
}
