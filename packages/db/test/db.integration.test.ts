import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, healthcheck, withTransaction, type Db } from "../src";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const TABLE = "phase0_tx_probe";

describe("@tbs/db against local Supabase", () => {
  let db: Db;

  beforeAll(async () => {
    db = createDb(DATABASE_URL, { max: 2 });
    await db.unsafe(
      `create table if not exists ${TABLE} (id uuid primary key, note text not null)`,
    );
  });

  afterAll(async () => {
    await db.unsafe(`drop table if exists ${TABLE}`);
    await db.end();
  });

  it("healthcheck() returns true for the local database", async () => {
    await expect(healthcheck(db)).resolves.toBe(true);
  });

  it("healthcheck() returns false when the database is unreachable", async () => {
    const dead = createDb("postgresql://postgres:postgres@127.0.0.1:1/postgres", {
      max: 1,
      connectTimeoutSeconds: 2,
    });
    try {
      await expect(healthcheck(dead)).resolves.toBe(false);
    } finally {
      await dead.end({ timeout: 0 });
    }
  });

  it("withTransaction commits when the callback resolves", async () => {
    const id = crypto.randomUUID();
    const result = await withTransaction(db, async (tx) => {
      await tx`insert into ${tx(TABLE)} (id, note) values (${id}, 'commit')`;
      return "done";
    });
    expect(result).toBe("done");
    const rows = await db`select id from ${db(TABLE)} where id = ${id}`;
    expect(rows).toHaveLength(1);
  });

  it("withTransaction rolls back and rethrows when the callback throws", async () => {
    const id = crypto.randomUUID();
    await expect(
      withTransaction(db, async (tx) => {
        await tx`insert into ${tx(TABLE)} (id, note) values (${id}, 'rollback')`;
        const inside = await tx`select id from ${tx(TABLE)} where id = ${id}`;
        expect(inside).toHaveLength(1);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const rows = await db`select id from ${db(TABLE)} where id = ${id}`;
    expect(rows).toHaveLength(0);
  });
});
