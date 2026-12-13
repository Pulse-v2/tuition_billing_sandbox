import postgres from "postgres";

export type Db = postgres.Sql;
export type Tx = postgres.TransactionSql;

export interface CreateDbOptions {
  /** Max pool size. Default 10. */
  max?: number;
  /**
   * Use prepared statements. Must be `false` behind the Supabase transaction pooler (e.g. on Vercel).
   * Default true.
   */
  prepare?: boolean;
  /** Seconds to wait for a connection before failing. Default 10. */
  connectTimeoutSeconds?: number;
}

/** Create a postgres.js client. Callers own its lifecycle and must `await db.end()`. */
export function createDb(url: string, options: CreateDbOptions = {}): Db {
  return postgres(url, {
    max: options.max ?? 10,
    prepare: options.prepare ?? true,
    connect_timeout: options.connectTimeoutSeconds ?? 10,
    onnotice: () => {},
  });
}

/**
 * Run `fn` inside one transaction. Commits when `fn` resolves, rolls back and rethrows when it throws.
 * Every money-touching write (and the jobs it enqueues) must go through a single call to this.
 */
export async function withTransaction<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  // postgres.js types `begin` as returning UnwrapPromiseArray<T>; for a non-array T this is T.
  return (await db.begin((tx) => fn(tx))) as T;
}

/** True if the database answers `select 1`; false on any connection or query error. */
export async function healthcheck(db: Db): Promise<boolean> {
  try {
    const rows = await db<{ ok: number }[]>`select 1 as ok`;
    return rows[0]?.ok === 1;
  } catch {
    return false;
  }
}
