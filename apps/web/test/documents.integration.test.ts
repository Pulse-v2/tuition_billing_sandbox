import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { currentPeriod } from "@tbs/core";
import { documentInvoicePdfKey, getJob, JOB_TYPES, runBillingForPeriod, type Db } from "@tbs/db";
import { createStorageClient, DOCUMENTS_BUCKET } from "@tbs/documents";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSchool, DATABASE_URL, testDb } from "../../../packages/db/test/fixtures";
import { createHandlers, type JobContext } from "../../worker/src/handlers";

// pino is a worker dependency, not a web one: a silent stand-in is enough for one handler call.
const silentLog = {
  info() {},
  warn() {},
  error() {},
  debug() {},
  child: () => silentLog,
} as unknown as JobContext["log"];

const rootEnv = fileURLToPath(new URL("../../../.env.local", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

// The caller is whoever the test says (route handlers read the Supabase session cookie otherwise).
const auth = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/auth", () => ({ getUserId: async () => auth.userId }));

process.env.DATABASE_URL ??= DATABASE_URL;
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";

const { GET: downloadRoute } = await import("@/app/api/documents/[id]/download/route");
const { POST: staffStatementRoute } = await import("@/app/api/families/[id]/statements/route");
const { POST: portalStatementRoute } = await import("@/app/api/portal/statements/route");

const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
const json = (url: string, body: unknown) =>
  new Request(`http://localhost${url}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const get = (url: string) => new Request(`http://localhost${url}`);

describe("Phase 7 routes: document downloads and statement requests", () => {
  let db: Db;
  const schools: string[] = [];
  let myFamily: string;
  let otherFamily: string;
  let adminId: string;
  let parentId: string;
  let otherParentId: string;
  let foreignAdminId: string;
  let documentId: string;

  async function addUser(schoolId: string, role: "admin" | "parent", familyId?: string) {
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
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is needed (see .env.example)");

    const school = await createSchool(db, [{ children: ["A"] }, { children: ["A"] }]);
    const foreign = await createSchool(db, [{ children: ["A"] }]);
    schools.push(school.schoolId, foreign.schoolId);
    [myFamily, otherFamily] = school.familyIds as [string, string];
    adminId = await addUser(school.schoolId, "admin");
    parentId = await addUser(school.schoolId, "parent", myFamily);
    otherParentId = await addUser(school.schoolId, "parent", otherFamily);
    foreignAdminId = await addUser(foreign.schoolId, "admin");

    // Bill and render my family's invoice PDF with the worker's handler.
    const summary = await runBillingForPeriod(db, {
      schoolId: school.schoolId,
      period: "2801-04",
      actorId: null,
    });
    const [invoice] = await db<{ id: string }[]>`
      select id from public.invoices where family_id = ${myFamily} and id = any(${summary.invoiceIds}::uuid[])
    `;
    const [jobRow] = await db<{ id: string }[]>`
      select id from public.jobs where idempotency_key = ${documentInvoicePdfKey(invoice!.id)}
    `;
    const job = (await getJob(db, jobRow!.id))!;
    const storage = createStorageClient({
      url: process.env.SUPABASE_URL ?? "http://127.0.0.1:54321",
      serviceRoleKey: key,
      bucket: DOCUMENTS_BUCKET,
    });
    const result = (await createHandlers({ storage })[JOB_TYPES.documentInvoicePdf]!.run(
      job.payload,
      {
        db,
        job,
        log: silentLog,
        now: () => new Date(),
        random: Math.random,
        timeScale: 1,
        exit: () => {
          throw new Error("exit");
        },
      },
    )) as { documentId: string };
    documentId = result.documentId;
  });

  beforeEach(() => {
    auth.userId = null;
  });

  afterAll(async () => {
    for (const schoolId of schools) await db`delete from public.jobs where school_id = ${schoolId}`;
    await db.end();
  });

  const download = (id = documentId) =>
    downloadRoute(get(`/api/documents/${id}/download`), params({ id }));

  it("the owning parent gets a 302 to a short-lived signed URL that serves the PDF", async () => {
    auth.userId = parentId;
    const res = await download();
    expect(res.status).toBe(302);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const location = res.headers.get("location")!;
    expect(location).toMatch(/\/storage\/v1\/object\/sign\/documents\/.+\.pdf\?token=/);
    const pdf = await fetch(location);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toContain("application/pdf");
    expect(new TextDecoder().decode((await pdf.arrayBuffer()).slice(0, 5))).toBe("%PDF-");
  });

  it("staff of the school can download too", async () => {
    auth.userId = adminId;
    expect((await download()).status).toBe(302);
  });

  it("another family's parent, staff of another school and unknown ids get 404; signed out gets 401", async () => {
    auth.userId = otherParentId;
    expect((await download()).status).toBe(404);
    auth.userId = foreignAdminId;
    expect((await download()).status).toBe(404);
    auth.userId = adminId;
    expect((await download(randomUUID())).status).toBe(404);
    expect((await download("not-a-uuid")).status).toBe(404);
    auth.userId = null;
    expect((await download()).status).toBe(401);
  });

  it("the signed URL does not work without its token (the bucket is private)", async () => {
    auth.userId = parentId;
    const location = (await download()).headers.get("location")!;
    const publicUrl = location
      .replace("/object/sign/", "/object/public/")
      .replace(/\?token=.*$/, "");
    expect((await fetch(publicUrl)).status).toBeGreaterThanOrEqual(400);
  });

  it("parents request their own statement; periods are validated", async () => {
    const period = currentPeriod(new Date(), "America/New_York");
    auth.userId = parentId;
    const ok = await portalStatementRoute(json("/api/portal/statements", { period }));
    expect(ok.status).toBe(202);
    const body = (await ok.json()) as { jobId: string };
    const [job] = await db<
      { payload: { familyId: string } }[]
    >`select payload from public.jobs where id = ${body.jobId}`;
    expect(job?.payload.familyId).toBe(myFamily);

    expect(
      (await portalStatementRoute(json("/api/portal/statements", { period: "2026-13" }))).status,
    ).toBe(400);
    expect(
      (await portalStatementRoute(json("/api/portal/statements", { period: "2999-01" }))).status,
    ).toBe(400);
    auth.userId = adminId; // staff are not parents
    expect((await portalStatementRoute(json("/api/portal/statements", { period }))).status).toBe(
      403,
    );
    auth.userId = null;
    expect((await portalStatementRoute(json("/api/portal/statements", { period }))).status).toBe(
      401,
    );
  });

  it("staff request statements only for families of their school", async () => {
    const period = currentPeriod(new Date(), "America/New_York");
    const url = `/api/families/${otherFamily}/statements`;
    auth.userId = adminId;
    expect(
      (await staffStatementRoute(json(url, { period }), params({ id: otherFamily }))).status,
    ).toBe(202);
    auth.userId = foreignAdminId;
    expect(
      (await staffStatementRoute(json(url, { period }), params({ id: otherFamily }))).status,
    ).toBe(404);
    auth.userId = parentId;
    expect(
      (await staffStatementRoute(json(url, { period }), params({ id: otherFamily }))).status,
    ).toBe(403);
  });
});
