import { assertCents, type Cents } from "@tbs/core";
import type { Tx } from "./client";

/** postgres.js returns bigint (int8) columns as strings. Convert to safe-integer cents or throw. */
export function toCents(value: string | number | bigint, label = "amount"): Cents {
  const n = typeof value === "number" ? value : Number(value);
  assertCents(n, label);
  return n;
}

/**
 * Name the acting user for this transaction. Server code connects as a privileged role without a JWT, so the
 * audit trigger reads `app.actor_id` instead of auth.uid(). Pass null for system actions (scheduler, worker).
 */
export async function setActor(tx: Tx, actorId: string | null): Promise<void> {
  await tx`select set_config('app.actor_id', ${actorId ?? ""}, true)`;
}
