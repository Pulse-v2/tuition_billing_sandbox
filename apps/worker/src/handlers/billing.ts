import { billingRunPayload, runBillingForPeriod, type JsonValue } from "@tbs/db";
import { defineHandler } from "./types";

/**
 * billing.run — create the period's invoices for one school. Idempotent: runBillingForPeriod skips families that
 * already have an invoice for the period (unique (family_id, period)).
 */
export const billingRunHandler = defineHandler(billingRunPayload, async (payload, ctx) => {
  const summary = await runBillingForPeriod(ctx.db, payload);
  ctx.log.info(
    {
      school_id: payload.schoolId,
      period: payload.period,
      created: summary.created,
      skipped: summary.skipped,
      failed: summary.failed.length,
    },
    "billing run finished",
  );
  if (summary.failed.length > 0) {
    // Partial failure: the invoices that did post are kept; a retry only creates the missing ones.
    throw new Error(
      `${summary.failed.length} family invoice(s) failed: ${summary.failed
        .map((f) => `${f.familyId}: ${f.error}`)
        .join("; ")}`,
    );
  }
  return summary as unknown as JsonValue; // plain JSON object (numbers, strings, arrays)
});
