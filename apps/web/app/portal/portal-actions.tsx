"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { secondaryButton } from "@/components/form-styles";
import { useHydrated } from "@/components/use-hydrated";
import { sendJson } from "@/components/send-json";
import { useAutoRefresh } from "@/components/use-auto-refresh";

/** While a payment is processing, re-render the page every 1.5 s so its outcome appears without a reload. */
export function AutoRefresh({ active }: { active: boolean }) {
  useAutoRefresh(active, 1_500);
  return null;
}

export function PayNowButton({
  invoiceId,
  period,
  disabled,
}: {
  invoiceId: string;
  period: string;
  disabled: boolean;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="flex flex-col items-end gap-1">
      <button
        type="button"
        className={secondaryButton}
        disabled={!hydrated || pending || disabled}
        aria-label={`Pay now for ${period}`}
        title={disabled ? "Add a card first" : undefined}
        onClick={async () => {
          setPending(true);
          setError(null);
          const result = await sendJson("POST", `/api/portal/invoices/${invoiceId}/pay`);
          setPending(false);
          if (!result.ok) return setError(result.error);
          router.refresh();
        }}
      >
        {pending ? "Paying…" : "Pay now"}
      </button>
      {error ? (
        <span role="alert" className="text-xs text-red-700">
          {error}
        </span>
      ) : null}
    </span>
  );
}
