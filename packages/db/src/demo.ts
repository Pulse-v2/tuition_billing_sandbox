import type { Db } from "./client";

/**
 * Wipe every tenant table and seed the public demo again, in one transaction (`private.demo_reset`, migration 0012).
 * `keepJobId` is the running demo.reset job, which survives so it can complete. Returns the Storage paths of the
 * documents that existed: Storage is not transactional, so the caller deletes those files afterwards.
 *
 * Destroys all data. Only for the public demo (worker DEMO_MODE=true) and `pnpm demo:reset`.
 */
export async function resetDemoData(db: Db, keepJobId: string | null): Promise<string[]> {
  const [row] = await db<
    { paths: string[] }[]
  >`select private.demo_reset(${keepJobId}::uuid) as paths`;
  return row?.paths ?? [];
}
