import type { Db } from "./client";

export interface HealthSnapshot {
  /** Newest heartbeat of a worker that has not shut down; null when none is running. */
  worker: { lastSeenAt: Date; ageMs: number } | null;
}

/**
 * Data for the public health endpoint. Deliberately says nothing about which workers run or where: only how fresh
 * the newest heartbeat is. Throws when the database cannot be reached.
 */
export async function getHealthSnapshot(db: Db, now: Date): Promise<HealthSnapshot> {
  const [row] = await db<{ last_seen_at: Date | null }[]>`
    select max(last_seen_at) as last_seen_at from public.worker_heartbeats where stopped_at is null
  `;
  const lastSeenAt = row?.last_seen_at ?? null;
  return {
    worker: lastSeenAt
      ? { lastSeenAt, ageMs: Math.max(0, now.getTime() - lastSeenAt.getTime()) }
      : null,
  };
}
