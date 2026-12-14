"use client";

import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { loadStripe, type Stripe } from "@stripe/stripe-js";
import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";
import { errorClass, noticeClass, primaryButton, secondaryButton } from "@/components/form-styles";
import { sendJson } from "@/components/send-json";

/** Real Stripe test mode: SetupIntent + Payment Element. The card goes straight to Stripe, never to our server. */
export function StripeCardForm({ publishableKey }: { publishableKey: string }) {
  const stripePromise = useMemo<Promise<Stripe | null>>(
    () => loadStripe(publishableKey),
    [publishableKey],
  );
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  if (!clientSecret) {
    return (
      <div className="flex flex-col gap-2">
        <div>
          <button
            type="button"
            className={secondaryButton}
            disabled={pending}
            onClick={async () => {
              setPending(true);
              setError(null);
              const result = await sendJson<{ clientSecret: string }>(
                "POST",
                "/api/portal/card/setup-intent",
              );
              setPending(false);
              if (!result.ok) return setError(result.error);
              setClientSecret(result.data.clientSecret);
            }}
          >
            {pending ? "Starting…" : "Update card"}
          </button>
        </div>
        {error ? (
          <p role="alert" className={errorClass}>
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <Elements stripe={stripePromise} options={{ clientSecret }}>
      <ConfirmSetup onDone={() => setClientSecret(null)} />
    </Elements>
  );
}

function ConfirmSetup({ onDone }: { onDone: () => void }) {
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!stripe || !elements) return;
    setPending(true);
    setError(null);
    const { error: stripeError, setupIntent } = await stripe.confirmSetup({
      elements,
      redirect: "if_required",
    });
    if (stripeError || !setupIntent) {
      setPending(false);
      return setError(stripeError?.message ?? "Card setup failed");
    }
    const result = await sendJson("POST", "/api/portal/card", { setupIntentId: setupIntent.id });
    setPending(false);
    if (!result.ok) return setError(result.error);
    setNotice("Card updated. It will be used for future charges.");
    router.refresh();
    onDone();
  }

  return (
    <form onSubmit={submit} aria-label="Update card" className="flex flex-col gap-3">
      <PaymentElement />
      <div>
        <button type="submit" disabled={pending || !stripe} className={primaryButton}>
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
