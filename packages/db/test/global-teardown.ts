import { createDb } from "../src";

/**
 * Integration tests bill throwaway "Test School …" fixtures, which leaves their follow-up jobs (charges, invoice
 * PDFs, notification sends) queued. Drop them after the run, so the next worker (dev or e2e) does not spend minutes
 * on work nobody will look at. Ledger rows stay: they are append-only by design.
 */
export default function setup() {
  return async () => {
    const db = createDb(
      process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
      { max: 1 },
    );
    try {
      await db`
        delete from public.jobs
        where status in ('queued', 'failed', 'dead')
          and school_id in (select id from public.schools where name like 'Test School %')
      `;
    } finally {
      await db.end();
    }
  };
}
