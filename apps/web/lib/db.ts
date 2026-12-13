import "server-only";
import { createDb, type Db } from "@tbs/db";
import { serverEnv } from "./env";

// One pool per server process (survives dev hot reloads via globalThis).
const globalForDb = globalThis as typeof globalThis & { __tbsDb?: Db };

export function db(): Db {
  if (!globalForDb.__tbsDb) {
    const url = serverEnv().DATABASE_URL;
    // The Supabase transaction pooler (port 6543) does not support prepared statements.
    globalForDb.__tbsDb = createDb(url, { max: 5, prepare: !url.includes(":6543") });
  }
  return globalForDb.__tbsDb;
}
