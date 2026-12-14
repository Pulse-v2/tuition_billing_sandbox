import { randomUUID } from "node:crypto";
import { createDb, getHealthSnapshot, type Db } from "@tbs/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testDb } from "../../../packages/db/test/fixtures";

// The route's database is whatever the test says: the real one, or one that cannot be reached.
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", () => ({ db: () => holder.db }));

const { GET: healthRoute } = await import("@/app/api/health/route");

describe("GET /api/health", () => {
  let db: Db;
  const workerId = `health-test-${randomUUID()}`;

  beforeAll(() => {
    db = testDb();
    holder.db = db;
  });

  afterAll(async () => {
    await db`delete from public.worker_heartbeats where worker_id = ${workerId}`;
    await db.end();
  });

  it("answers 200 with the age of the newest live heartbeat and no worker ids", async () => {
    await db`
      insert into public.worker_heartbeats (worker_id, started_at, last_seen_at)
      values (${workerId}, now(), now())`;

    const res = await healthRoute();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as {
      status: string;
      db: string;
      worker: { lastSeenAt: string; ageMs: number } | null;
    };
    expect(body).toMatchObject({ status: "ok", db: "ok" });
    expect(body.worker?.ageMs).toBeGreaterThanOrEqual(0);
    expect(body.worker?.ageMs).toBeLessThan(30_000);
    expect(JSON.stringify(body)).not.toContain(workerId);
  });

  it("ignores workers that shut down", async () => {
    const now = new Date();
    await db`
      update public.worker_heartbeats set last_seen_at = ${new Date(now.getTime() + 60_000)}, stopped_at = now()
      where worker_id = ${workerId}`;
    const snapshot = await getHealthSnapshot(db, now);
    // A stopped worker's (future-dated) heartbeat must not be the one reported.
    expect(snapshot.worker?.lastSeenAt.getTime() ?? 0).toBeLessThanOrEqual(now.getTime());
  });

  it("answers 503 without details when the database is unreachable", async () => {
    const dead = createDb("postgresql://postgres:postgres@127.0.0.1:1/postgres", {
      max: 1,
      connectTimeoutSeconds: 2,
    });
    holder.db = dead;
    try {
      const res = await healthRoute();
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({
        status: "error",
        db: "unreachable",
        worker: null,
        commit: null,
      });
    } finally {
      holder.db = db;
      await dead.end({ timeout: 1 });
    }
  });
});
