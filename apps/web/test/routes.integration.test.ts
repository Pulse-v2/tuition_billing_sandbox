import { randomUUID } from "node:crypto";
import { runBillingForPeriod, type Db } from "@tbs/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSchool,
  DATABASE_URL,
  testDb,
  type SchoolFixture,
} from "../../../packages/db/test/fixtures";

// Route handlers read the signed-in user from the Supabase session cookie; here the caller is whoever the test says.
const auth = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/auth", () => ({ getUserId: async () => auth.userId }));

process.env.DATABASE_URL ??= DATABASE_URL;
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
process.env.STRIPE_FAKE = "true";
process.env.STRIPE_SECRET_KEY = "";

const { GET: listFamiliesRoute } = await import("@/app/api/families/route");
const { POST: adjustmentRoute } = await import("@/app/api/families/[id]/adjustments/route");
const { POST: createFeePlanRoute } = await import("@/app/api/fee-plans/route");
const { PATCH: updateFeePlanRoute } = await import("@/app/api/fee-plans/[id]/route");
const { POST: addStudentRoute } = await import("@/app/api/families/[id]/students/route");
const { GET: portalRoute } = await import("@/app/api/portal/route");
const { POST: payRoute } = await import("@/app/api/portal/invoices/[id]/pay/route");
const { POST: cardRoute } = await import("@/app/api/portal/card/route");
const { POST: remindersRoute } = await import("@/app/api/families/reminders/route");

let periodSeq = 0;
/** This file only bills periods in the 2700s. */
const nextPeriod = () => `${2700 + (periodSeq += 1)}-0${1 + (periodSeq % 9)}`;

function json(method: string, url: string, body?: unknown): Request {
  return new Request(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });

describe("Phase 6 route handlers (role and scope checks)", () => {
  let db: Db;
  let school: SchoolFixture;
  let adminId: string;
  let parentId: string;
  let myFamily: string;
  let otherFamily: string;
  const schools: string[] = [];

  async function addUser(
    schoolId: string,
    role: "admin" | "parent",
    familyId?: string,
  ): Promise<string> {
    const id = randomUUID();
    await db`
      insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data)
      values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated',
              ${`${role}-${id.slice(0, 8)}@fixture.test`}, '{}')
    `;
    await db`
      insert into public.memberships (profile_id, school_id, role, family_id)
      values (${id}, ${schoolId}, ${role}, ${familyId ?? null})
    `;
    return id;
  }

  beforeAll(async () => {
    db = testDb(5);
    school = await createSchool(db, [{ children: ["A"] }, { children: ["B"] }]);
    schools.push(school.schoolId);
    [myFamily, otherFamily] = school.familyIds as [string, string];
    adminId = await addUser(school.schoolId, "admin");
    parentId = await addUser(school.schoolId, "parent", myFamily);
    await runBillingForPeriod(db, {
      schoolId: school.schoolId,
      period: nextPeriod(),
      actorId: null,
    });
    await db`delete from public.jobs where school_id = ${school.schoolId}`;
  });

  afterAll(async () => {
    if (schools.length) await db`delete from public.jobs where school_id = any(${schools}::uuid[])`;
    await db.end();
    // The route handlers' own pool (apps/web/lib/db.ts) lives on globalThis.
    const web = (globalThis as { __tbsDb?: Db }).__tbsDb;
    await web?.end();
  });

  beforeEach(() => {
    auth.userId = null;
  });

  it("401 signed out, 403 for a parent on staff APIs", async () => {
    expect((await listFamiliesRoute(json("GET", "/api/families"))).status).toBe(401);
    auth.userId = parentId;
    expect((await listFamiliesRoute(json("GET", "/api/families"))).status).toBe(403);
  });

  it("lists families with a stable cursor and validates the query", async () => {
    auth.userId = school.staffId;
    const first = await listFamiliesRoute(json("GET", "/api/families?limit=1&sort=name"));
    expect(first.status).toBe(200);
    const page1 = (await first.json()) as { rows: { id: string }[]; nextCursor: string };
    const second = await listFamiliesRoute(
      json("GET", `/api/families?limit=1&sort=name&cursor=${page1.nextCursor}`),
    );
    const page2 = (await second.json()) as { rows: { id: string }[]; nextCursor: string | null };
    expect([page1.rows[0]!.id, page2.rows[0]!.id]).toEqual([myFamily, otherFamily]);
    expect(page2.nextCursor).toBeNull();

    expect((await listFamiliesRoute(json("GET", "/api/families?limit=1000"))).status).toBe(400);
    expect(
      (
        await listFamiliesRoute(
          json("GET", `/api/families?sort=balance&cursor=${page1.nextCursor}`),
        )
      ).status,
    ).toBe(400);
  });

  it("manual adjustment requires a reason (400) and records the entry and audit row", async () => {
    auth.userId = school.staffId;
    const url = `/api/families/${myFamily}/adjustments`;
    for (const body of [
      { kind: "credit", amountCents: 5000 },
      { kind: "credit", amountCents: 5000, reason: "  " },
      { kind: "credit", amountCents: 50.5, reason: "Float cents" },
    ]) {
      const res = await adjustmentRoute(json("POST", url, body), params({ id: myFamily }));
      expect(res.status).toBe(400);
    }

    const res = await adjustmentRoute(
      json("POST", url, { kind: "credit", amountCents: 5000, reason: "Goodwill" }),
      params({ id: myFamily }),
    );
    expect(res.status).toBe(201);
    const { adjustmentId } = (await res.json()) as { adjustmentId: string };
    const [audit] = await db`
      select actor_id, after ->> 'amount_cents' as amount, after ->> 'reason' as reason from public.audit_log
      where entity = 'adjustments' and entity_id = ${adjustmentId}
    `;
    expect(audit).toEqual({
      actor_id: school.staffId,
      amount: "-5000",
      reason: "Credit: Goodwill",
    });
  });

  it("adjustments on another school's family are a 404", async () => {
    const other = await createSchool(db, [{ children: ["A"] }]);
    schools.push(other.schoolId);
    auth.userId = school.staffId;
    const res = await adjustmentRoute(
      json("POST", `/api/families/${other.familyIds[0]}/adjustments`, {
        kind: "credit",
        amountCents: 100,
        reason: "Not mine",
      }),
      params({ id: other.familyIds[0]! }),
    );
    expect(res.status).toBe(404);
  });

  it("accountant cannot create or edit fee plans or add students (403); admin can (audited)", async () => {
    auth.userId = school.staffId; // accountant
    const plan = { name: `Route plan ${randomUUID().slice(0, 6)}`, amountCents: 77_700 };
    expect((await createFeePlanRoute(json("POST", "/api/fee-plans", plan))).status).toBe(403);
    const [planA] = await db<{ id: string }[]>`
      select id from public.fee_plans where school_id = ${school.schoolId} and name = 'Plan A'
    `;
    expect(
      (
        await updateFeePlanRoute(
          json("PATCH", `/api/fee-plans/${planA!.id}`, { amountCents: 1 }),
          params({ id: planA!.id }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await addStudentRoute(
          json("POST", `/api/families/${myFamily}/students`, {
            firstName: "A",
            lastName: "B",
            grade: "1",
          }),
          params({ id: myFamily }),
        )
      ).status,
    ).toBe(403);

    auth.userId = adminId;
    const created = await createFeePlanRoute(json("POST", "/api/fee-plans", plan));
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const [audit] = await db`
      select actor_id from public.audit_log where entity = 'fee_plans' and entity_id = ${id} and action = 'insert'
    `;
    expect(audit?.actor_id).toBe(adminId);
    expect((await createFeePlanRoute(json("POST", "/api/fee-plans", plan))).status).toBe(409);
    expect(
      (
        await createFeePlanRoute(
          json("POST", "/api/fee-plans", { name: "Float", amountCents: 1.5 }),
        )
      ).status,
    ).toBe(400);
  });

  it("parent sees only their own family and gets 403 for another family's invoice", async () => {
    auth.userId = parentId;
    const res = await portalRoute();
    expect(res.status).toBe(200);
    const view = (await res.json()) as { familyId: string; openInvoices: { id: string }[] };
    expect(view.familyId).toBe(myFamily);

    const [theirs] = await db<
      { id: string }[]
    >`select id from public.invoices where family_id = ${otherFamily}`;
    const denied = await payRoute(
      json("POST", `/api/portal/invoices/${theirs!.id}/pay`),
      params({ id: theirs!.id }),
    );
    expect(denied.status).toBe(403);

    const [mine] = await db<
      { id: string }[]
    >`select id from public.invoices where family_id = ${myFamily}`;
    await db`update public.invoices set status = 'past_due' where id = ${mine!.id}`;
    const paid = await payRoute(
      json("POST", `/api/portal/invoices/${mine!.id}/pay`),
      params({ id: mine!.id }),
    );
    expect(paid.status).toBe(202);
    expect(
      await db`select 1 from public.jobs where type = 'invoice.charge' and payload ->> 'invoiceId' = ${mine!.id}`,
    ).toHaveLength(1);

    // Staff are not parents: the portal API refuses them.
    auth.userId = school.staffId;
    expect((await portalRoute()).status).toBe(403);
  });

  it("fake-mode card form accepts Stripe test numbers only", async () => {
    auth.userId = parentId;
    const bad = await cardRoute(
      json("POST", "/api/portal/card", { cardNumber: "4111 1111 1111 1111" }),
    );
    expect(bad.status).toBe(400);
    const ok = await cardRoute(
      json("POST", "/api/portal/card", { cardNumber: "4242 4242 4242 4242" }),
    );
    expect(ok.status).toBe(200);
    const [family] = await db`
      select default_payment_method_id from public.families where id = ${myFamily}
    `;
    expect(family?.default_payment_method_id).toBe("pm_card_visa");
    const [audit] = await db`
      select actor_id from public.audit_log
      where entity = 'families' and entity_id = ${myFamily} and action = 'update'
      order by created_at desc limit 1
    `;
    expect(audit?.actor_id).toBe(parentId);
  });

  it("reminders: staff only, validated body", async () => {
    auth.userId = parentId;
    expect(
      (await remindersRoute(json("POST", "/api/families/reminders", { familyIds: [myFamily] })))
        .status,
    ).toBe(403);
    auth.userId = school.staffId;
    expect(
      (await remindersRoute(json("POST", "/api/families/reminders", { familyIds: [] }))).status,
    ).toBe(400);
    const res = await remindersRoute(
      json("POST", "/api/families/reminders", { familyIds: [otherFamily] }),
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ enqueued: 1, alreadySent: 0, skipped: 0 });
  });
});
