import type postgres from "postgres";
import { z } from "zod";
import type { Db, Tx } from "./client";

/**
 * Chaos flags (Monitor → Chaos panel) and the ops-action log.
 *
 * A flag is a row in `chaos_flags` per (school, key); absent or expired means off. The web route (admin only) writes
 * them; the worker reads them when it runs a job, and only obeys them when started with CHAOS_ENABLED=true.
 */

export const CHAOS_FLAG_KEYS = ["delay_webhooks", "kill_next_charge", "email_outage"] as const;
export type ChaosFlagKey = (typeof CHAOS_FLAG_KEYS)[number];

/** Parameters per flag, validated on write (web route) and on read (worker). */
export const chaosFlagParams = {
  /** Hold stripe.event.process jobs until `seconds` after the event was received. */
  delay_webhooks: z.object({ seconds: z.number().int().min(1).max(600) }),
  /** The next invoice.charge exits the worker process just before its transaction commits. One-shot. */
  kill_next_charge: z.object({}),
  /** Fake email provider fails (Phase 7; stored and shown only for now). */
  email_outage: z.object({ minutes: z.number().int().min(1).max(120) }),
} satisfies Record<ChaosFlagKey, z.ZodType>;

export type ChaosFlagParams<K extends ChaosFlagKey> = z.infer<(typeof chaosFlagParams)[K]>;

export interface ChaosFlag {
  key: ChaosFlagKey;
  params: Record<string, unknown>;
  expiresAt: Date | null;
  setBy: string | null;
  updatedAt: Date;
}

interface FlagRow {
  key: ChaosFlagKey;
  params: Record<string, unknown>;
  expires_at: Date | null;
  set_by: string | null;
  updated_at: Date;
}

const toFlag = (r: FlagRow): ChaosFlag => ({
  key: r.key,
  params: r.params,
  expiresAt: r.expires_at,
  setBy: r.set_by,
  updatedAt: r.updated_at,
});

/** The active flag's parameters, or null when the flag is off (absent, expired, or its params no longer parse). */
export async function getChaosFlag<K extends ChaosFlagKey>(
  db: Db | Tx,
  input: { schoolId: string; key: K; now: Date },
): Promise<ChaosFlagParams<K> | null> {
  const [row] = await db<{ params: unknown }[]>`
    select params from public.chaos_flags
    where school_id = ${input.schoolId} and key = ${input.key}
      and (expires_at is null or expires_at > ${input.now})
  `;
  if (!row) return null;
  const parsed = chaosFlagParams[input.key].safeParse(row.params);
  return parsed.success ? (parsed.data as ChaosFlagParams<K>) : null;
}

/**
 * Turn a one-shot flag off and report whether it was on. A single `delete … returning`, so of several workers racing
 * for it exactly one gets `true`. Pass the pool (not a transaction) when the deletion must survive a rollback.
 */
export async function consumeChaosFlag(
  db: Db | Tx,
  input: { schoolId: string; key: ChaosFlagKey; now: Date },
): Promise<boolean> {
  const rows = await db`
    delete from public.chaos_flags
    where school_id = ${input.schoolId} and key = ${input.key}
      and (expires_at is null or expires_at > ${input.now})
    returning id
  `;
  return rows.length > 0;
}

export interface SetChaosFlagInput<K extends ChaosFlagKey> {
  schoolId: string;
  key: K;
  params: ChaosFlagParams<K>;
  expiresAt: Date | null;
  actorId: string | null;
  now: Date;
}

/** Turn a flag on (or replace its params/expiry). Call inside the route's transaction, after setActor. */
export async function setChaosFlag<K extends ChaosFlagKey>(
  tx: Tx,
  input: SetChaosFlagInput<K>,
): Promise<void> {
  const params = chaosFlagParams[input.key].parse(input.params) as postgres.JSONValue;
  await tx`
    insert into public.chaos_flags (school_id, key, params, expires_at, set_by, created_at, updated_at)
    values (${input.schoolId}, ${input.key}, ${tx.json(params)}, ${input.expiresAt}, ${input.actorId},
            ${input.now}, ${input.now})
    on conflict (school_id, key) do update
      set params = excluded.params, expires_at = excluded.expires_at, set_by = excluded.set_by,
          updated_at = excluded.updated_at
  `;
}

/** Turn a flag off. Returns false if it was not set. */
export async function clearChaosFlag(
  tx: Tx,
  input: { schoolId: string; key: ChaosFlagKey },
): Promise<boolean> {
  const rows = await tx`
    delete from public.chaos_flags where school_id = ${input.schoolId} and key = ${input.key} returning id
  `;
  return rows.length > 0;
}

/** Flags currently on for a school. */
export async function listActiveChaosFlags(
  db: Db,
  input: { schoolId: string; now: Date },
): Promise<ChaosFlag[]> {
  const rows = await db<FlagRow[]>`
    select key, params, expires_at, set_by, updated_at from public.chaos_flags
    where school_id = ${input.schoolId} and (expires_at is null or expires_at > ${input.now})
    order by key
  `;
  return rows.map(toFlag);
}

// ---------------------------------------------------------------------------------------------------------
export type OpsActionKind = "chaos" | "ops";

export interface RecordOpsActionInput {
  schoolId: string;
  actorId: string | null;
  kind: OpsActionKind;
  action: string;
  targetId?: string | null;
  params?: Record<string, unknown>;
  now: Date;
}

/** Append to the ops log (audited by trigger). Call inside the same transaction as the action itself. */
export async function recordOpsAction(tx: Tx, input: RecordOpsActionInput): Promise<string> {
  const [row] = await tx<{ id: string }[]>`
    insert into public.ops_actions (school_id, actor_id, kind, action, target_id, params, created_at)
    values (${input.schoolId}, ${input.actorId}, ${input.kind}, ${input.action}, ${input.targetId ?? null},
            ${tx.json((input.params ?? {}) as postgres.JSONValue)}, ${input.now})
    returning id
  `;
  if (!row) throw new Error("ops_actions insert returned no row");
  return row.id;
}
