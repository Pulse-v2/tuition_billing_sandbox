import { NotFoundError, ValidationError, type Cents } from "@tbs/core";
import { z } from "zod";
import type { Db } from "./client";
import { toCents } from "./util";

// ---------------------------------------------------------------------------------------------------------
// Families list: search, filters, sort, keyset pagination.
// ---------------------------------------------------------------------------------------------------------

export const FAMILY_SORTS = ["name", "balance", "created"] as const;
export type FamilySort = (typeof FAMILY_SORTS)[number];
export type SortDir = "asc" | "desc";
export const FAMILY_STATUSES = ["active", "inactive", "archived"] as const;
export type FamilyStatus = (typeof FAMILY_STATUSES)[number];

export const listFamiliesSchema = z.object({
  schoolId: z.guid(),
  q: z.string().trim().max(100).optional(),
  status: z.enum(FAMILY_STATUSES).optional(),
  /** "positive": balance > 0 (the family owes money). */
  balance: z.literal("positive").optional(),
  pastDue: z.boolean().optional(),
  sort: z.enum(FAMILY_SORTS).default("name"),
  dir: z.enum(["asc", "desc"]).default("asc"),
  limit: z.number().int().min(1).max(100).default(25),
  cursor: z.string().max(500).optional(),
});
export type ListFamiliesInput = z.input<typeof listFamiliesSchema>;

export interface FamilyListRow {
  id: string;
  name: string;
  billingEmail: string;
  status: FamilyStatus;
  createdAt: Date;
  balanceCents: Cents;
  hasPastDue: boolean;
  studentNames: string;
}

export interface FamilyListPage {
  rows: FamilyListRow[];
  /** Opaque cursor for the page after this one, or null on the last page. */
  nextCursor: string | null;
  /** Opaque cursor for the page before this one, or null on the first page. */
  prevCursor: string | null;
}

/**
 * Cursor contents. `k` is the sort key of the boundary row as Postgres text (exact: timestamps keep microseconds,
 * bigints keep every digit), `id` breaks ties, `b` marks a "previous page" cursor. Sort and direction are part of the
 * cursor so a cursor from another ordering is rejected instead of returning a wrong page.
 */
const cursorSchema = z.object({
  s: z.enum(FAMILY_SORTS),
  d: z.enum(["asc", "desc"]),
  k: z.string().max(200),
  id: z.guid(),
  b: z.boolean(),
});
type Cursor = z.infer<typeof cursorSchema>;

export function encodeFamilyCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodeFamilyCursor(value: string, sort: FamilySort, dir: SortDir): Cursor {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    throw new ValidationError("cursor is not valid");
  }
  const parsed = cursorSchema.safeParse(json);
  if (!parsed.success) throw new ValidationError("cursor is not valid");
  if (parsed.data.s !== sort || parsed.data.d !== dir) {
    throw new ValidationError(
      "cursor belongs to a different sort order: start from the first page",
    );
  }
  return parsed.data;
}

/** Escape LIKE wildcards so a search for "50%" matches the text, not "50 followed by anything". */
function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * One page of a school's families. Keyset pagination on (sort key, id): every page is "rows strictly after the
 * boundary row", so pages never overlap or skip rows even when many families share a name or balance, and rows added
 * meanwhile only appear in their sorted place. No OFFSET: the cost of page N does not grow with N.
 */
export async function listFamilies(db: Db, raw: ListFamiliesInput): Promise<FamilyListPage> {
  const parsed = listFamiliesSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError(
      parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
    );
  }
  const input = parsed.data;
  const cursor = input.cursor ? decodeFamilyCursor(input.cursor, input.sort, input.dir) : null;
  const backward = cursor?.b ?? false;
  // Reading backwards = reading the reversed order forwards from the boundary, then flipping the page.
  const ascending = (input.dir === "asc") !== backward;

  // postgres.js fragments are single-use, so each place that needs one gets a fresh one.
  const col = () =>
    input.sort === "name"
      ? db`fl.name`
      : input.sort === "balance"
        ? db`fl.balance_cents`
        : db`fl.created_at`;
  const castKey = (k: string) =>
    input.sort === "name"
      ? db`${k}::text`
      : input.sort === "balance"
        ? db`${k}::bigint`
        : db`${k}::timestamptz`;
  const order = () => (ascending ? db`asc` : db`desc`);

  const q = input.q ? likePattern(input.q) : null;
  const rows = await db<
    {
      id: string;
      name: string;
      billing_email: string;
      status: FamilyStatus;
      created_at: Date;
      balance_cents: string;
      has_past_due: boolean;
      student_names: string;
      sort_key: string;
    }[]
  >`
    select fl.id, fl.name, fl.billing_email, fl.status, fl.created_at, fl.balance_cents, fl.has_past_due,
           fl.student_names, ${col()}::text as sort_key
    from public.family_list fl
    where fl.school_id = ${input.schoolId}
      ${input.status ? db`and fl.status = ${input.status}` : db``}
      ${input.balance === "positive" ? db`and fl.balance_cents > 0` : db``}
      ${input.pastDue === true ? db`and fl.has_past_due` : input.pastDue === false ? db`and not fl.has_past_due` : db``}
      ${
        q
          ? db`and (
              fl.name ilike ${q} or fl.billing_email ilike ${q}
              or exists (
                select 1 from public.students s
                where s.family_id = fl.id and (s.first_name || ' ' || s.last_name) ilike ${q}
              )
            )`
          : db``
      }
      ${
        cursor
          ? ascending
            ? db`and (${col()}, fl.id) > (${castKey(cursor.k)}, ${cursor.id}::uuid)`
            : db`and (${col()}, fl.id) < (${castKey(cursor.k)}, ${cursor.id}::uuid)`
          : db``
      }
    order by ${col()} ${order()}, fl.id ${order()}
    limit ${input.limit + 1}
  `;

  const more = rows.length > input.limit;
  const page = rows.slice(0, input.limit);
  if (backward) page.reverse();

  const first = page[0];
  const last = page[page.length - 1];
  const make = (row: (typeof page)[number], b: boolean) =>
    encodeFamilyCursor({ s: input.sort, d: input.dir, k: row.sort_key, id: row.id, b });

  // Forward: more rows follow when we over-fetched; rows precede whenever we started from a cursor.
  // Backward: the mirror image.
  const hasNext = backward ? true : more;
  const hasPrev = backward ? more : cursor !== null;

  return {
    rows: page.map((r) => ({
      id: r.id,
      name: r.name,
      billingEmail: r.billing_email,
      status: r.status,
      createdAt: r.created_at,
      balanceCents: toCents(r.balance_cents),
      hasPastDue: r.has_past_due,
      studentNames: r.student_names,
    })),
    nextCursor: hasNext && last ? make(last, false) : null,
    prevCursor: hasPrev && first ? make(first, true) : null,
  };
}

// ---------------------------------------------------------------------------------------------------------
// Family detail.
// ---------------------------------------------------------------------------------------------------------

export interface FamilyDetail {
  id: string;
  schoolId: string;
  name: string;
  billingEmail: string;
  phone: string | null;
  status: FamilyStatus;
  balanceCents: Cents;
  hasCard: boolean;
  guardians: {
    id: string;
    name: string;
    email: string | null;
    phone: string | null;
    isPrimary: boolean;
  }[];
  students: {
    id: string;
    firstName: string;
    lastName: string;
    grade: string;
    status: string;
    enrollments: {
      id: string;
      feePlanId: string;
      feePlanName: string;
      amountCents: Cents;
      startsOn: string;
      endsOn: string | null;
    }[];
  }[];
  discounts: {
    discountId: string;
    name: string;
    kind: "percent" | "fixed";
    value: number;
    scope: string;
    studentId: string | null;
    studentName: string | null;
  }[];
  invoices: {
    id: string;
    period: string;
    status: "open" | "paid" | "past_due" | "void";
    totalCents: Cents;
    dueDate: string;
    attempts: number;
    createdAt: Date;
    lines: { description: string; kind: "tuition" | "discount"; amountCents: Cents }[];
  }[];
  payments: {
    id: string;
    invoiceId: string;
    period: string;
    amountCents: Cents;
    status: "pending" | "succeeded" | "failed";
    attemptNo: number;
    failureMessage: string | null;
    createdAt: Date;
  }[];
}

/** Everything the family page shows except the statement and audit history. NotFound outside `schoolId`. */
export async function getFamilyDetail(
  db: Db,
  input: { schoolId: string; familyId: string },
): Promise<FamilyDetail> {
  const [family] = await db<
    {
      id: string;
      school_id: string;
      name: string;
      billing_email: string;
      phone: string | null;
      status: FamilyStatus;
      balance_cents: string;
      default_payment_method_id: string | null;
    }[]
  >`
    select f.id, f.school_id, f.name, f.billing_email, f.phone, f.status, fl.balance_cents, f.default_payment_method_id
    from public.families f
    join public.family_list fl on fl.id = f.id
    where f.id = ${input.familyId} and f.school_id = ${input.schoolId}
  `;
  if (!family) throw new NotFoundError("Family not found");

  const [guardians, students, enrollments, discounts, invoices, payments, lines] =
    await Promise.all([
      db<
        {
          id: string;
          name: string;
          email: string | null;
          phone: string | null;
          is_primary: boolean;
        }[]
      >`
      select id, name, email, phone, is_primary from public.guardians
      where family_id = ${family.id} order by is_primary desc, name
    `,
      db<{ id: string; first_name: string; last_name: string; grade: string; status: string }[]>`
      select id, first_name, last_name, grade, status from public.students
      where family_id = ${family.id} order by first_name, last_name, id
    `,
      db<
        {
          id: string;
          student_id: string;
          fee_plan_id: string;
          name: string;
          amount_cents: string;
          starts_on: string;
          ends_on: string | null;
        }[]
      >`
      select e.id, e.student_id, e.fee_plan_id, p.name, p.amount_cents, e.starts_on::text as starts_on,
             e.ends_on::text as ends_on
      from public.enrollments e
      join public.students s on s.id = e.student_id
      join public.fee_plans p on p.id = e.fee_plan_id
      where s.family_id = ${family.id}
      order by e.starts_on, e.id
    `,
      db<
        {
          discount_id: string;
          name: string;
          kind: "percent" | "fixed";
          value: string;
          scope: string;
          student_id: string | null;
          student_name: string | null;
        }[]
      >`
      select d.id as discount_id, d.name, d.kind, d.value, d.scope, null::uuid as student_id, null as student_name
      from public.family_discounts fd join public.discounts d on d.id = fd.discount_id
      where fd.family_id = ${family.id}
      union all
      select d.id, d.name, d.kind, d.value, d.scope, s.id, s.first_name || ' ' || s.last_name
      from public.student_discounts sd
      join public.discounts d on d.id = sd.discount_id
      join public.students s on s.id = sd.student_id
      where s.family_id = ${family.id}
      order by 2, 7 nulls first
    `,
      db<
        {
          id: string;
          period: string;
          status: "open" | "paid" | "past_due" | "void";
          total_cents: string;
          due_date: string;
          attempts: number;
          created_at: Date;
        }[]
      >`
      select i.id, i.period, i.status, i.total_cents, i.due_date::text as due_date, i.created_at,
             (select count(*)::int from public.payments p where p.invoice_id = i.id) as attempts
      from public.invoices i
      where i.family_id = ${family.id}
      order by i.period desc
    `,
      db<
        {
          id: string;
          invoice_id: string;
          period: string;
          amount_cents: string;
          status: "pending" | "succeeded" | "failed";
          attempt_no: number;
          failure_message: string | null;
          created_at: Date;
        }[]
      >`
      select p.id, p.invoice_id, i.period, p.amount_cents, p.status, p.attempt_no, p.failure_message, p.created_at
      from public.payments p join public.invoices i on i.id = p.invoice_id
      where p.family_id = ${family.id}
      order by p.created_at desc, p.id
      limit 100
    `,
      db<
        {
          invoice_id: string;
          description: string;
          kind: "tuition" | "discount";
          amount_cents: string;
        }[]
      >`
      select l.invoice_id, l.description, l.kind, l.amount_cents
      from public.invoice_lines l join public.invoices i on i.id = l.invoice_id
      where i.family_id = ${family.id}
      order by l.invoice_id, l.position
    `,
    ]);

  return {
    id: family.id,
    schoolId: family.school_id,
    name: family.name,
    billingEmail: family.billing_email,
    phone: family.phone,
    status: family.status,
    balanceCents: toCents(family.balance_cents),
    hasCard: family.default_payment_method_id !== null,
    guardians: guardians.map((g) => ({
      id: g.id,
      name: g.name,
      email: g.email,
      phone: g.phone,
      isPrimary: g.is_primary,
    })),
    students: students.map((s) => ({
      id: s.id,
      firstName: s.first_name,
      lastName: s.last_name,
      grade: s.grade,
      status: s.status,
      enrollments: enrollments
        .filter((e) => e.student_id === s.id)
        .map((e) => ({
          id: e.id,
          feePlanId: e.fee_plan_id,
          feePlanName: e.name,
          amountCents: toCents(e.amount_cents),
          startsOn: e.starts_on,
          endsOn: e.ends_on,
        })),
    })),
    discounts: discounts.map((d) => ({
      discountId: d.discount_id,
      name: d.name,
      kind: d.kind,
      value: Number(d.value),
      scope: d.scope,
      studentId: d.student_id,
      studentName: d.student_name,
    })),
    invoices: invoices.map((i) => ({
      id: i.id,
      period: i.period,
      status: i.status,
      totalCents: toCents(i.total_cents),
      dueDate: i.due_date,
      attempts: i.attempts,
      createdAt: i.created_at,
      lines: lines
        .filter((l) => l.invoice_id === i.id)
        .map((l) => ({
          description: l.description,
          kind: l.kind,
          amountCents: toCents(l.amount_cents),
        })),
    })),
    payments: payments.map((p) => ({
      id: p.id,
      invoiceId: p.invoice_id,
      period: p.period,
      amountCents: toCents(p.amount_cents),
      status: p.status,
      attemptNo: p.attempt_no,
      failureMessage: p.failure_message,
      createdAt: p.created_at,
    })),
  };
}

// ---------------------------------------------------------------------------------------------------------
// Ledger statement with running balance.
// ---------------------------------------------------------------------------------------------------------

export interface StatementLine {
  entryId: string;
  kind: string;
  memo: string | null;
  createdAt: Date;
  /** Positive: the family owes more (invoice, debit adjustment). Negative: payment or credit. */
  amountCents: Cents;
  balanceCents: Cents;
}

/**
 * The family's accounts-receivable lines in posting order, each with the balance after it. The last line's balance
 * equals family_balances.balance_cents. Window function in Postgres: no money arithmetic in JS.
 */
export async function familyStatement(db: Db, familyId: string): Promise<StatementLine[]> {
  const rows = await db<
    {
      entry_id: string;
      kind: string;
      memo: string | null;
      created_at: Date;
      amount_cents: string;
      balance_cents: string;
    }[]
  >`
    select e.id as entry_id, e.kind, e.memo, e.created_at, l.amount_cents,
           sum(l.amount_cents) over (order by e.created_at, e.id, l.id rows unbounded preceding) as balance_cents
    from public.ledger_accounts a
    join public.journal_lines l on l.account_id = a.id
    join public.journal_entries e on e.id = l.entry_id
    where a.family_id = ${familyId} and a.code = 'accounts_receivable'
    order by e.created_at, e.id, l.id
  `;
  return rows.map((r) => ({
    entryId: r.entry_id,
    kind: r.kind,
    memo: r.memo,
    createdAt: r.created_at,
    amountCents: toCents(r.amount_cents),
    balanceCents: toCents(r.balance_cents),
  }));
}

// ---------------------------------------------------------------------------------------------------------
// Audit history.
// ---------------------------------------------------------------------------------------------------------

export interface AuditEntry {
  id: string;
  action: "insert" | "update" | "delete";
  entity: string;
  entityId: string;
  actorEmail: string | null;
  before: unknown;
  after: unknown;
  createdAt: Date;
}

/**
 * Audit rows about the family and the rows hanging off it (students, guardians, enrollments, discounts links,
 * adjustments, invoices), newest first.
 */
export async function familyAuditHistory(
  db: Db,
  input: { schoolId: string; familyId: string; limit?: number },
): Promise<AuditEntry[]> {
  const rows = await db<
    {
      id: string;
      action: "insert" | "update" | "delete";
      entity: string;
      entity_id: string;
      email: string | null;
      before: unknown;
      after: unknown;
      created_at: Date;
    }[]
  >`
    select al.id, al.action, al.entity, al.entity_id, p.email, al.before, al.after, al.created_at
    from public.audit_log al
    left join public.profiles p on p.id = al.actor_id
    where al.school_id = ${input.schoolId}
      and (
        (al.entity = 'families' and al.entity_id = ${input.familyId})
        or coalesce(al.after ->> 'family_id', al.before ->> 'family_id') = ${input.familyId}::text
        or (al.entity in ('enrollments', 'student_discounts')
            and coalesce(al.after ->> 'student_id', al.before ->> 'student_id') in (
              select id::text from public.students where family_id = ${input.familyId}
            ))
      )
    order by al.created_at desc, al.id desc
    limit ${input.limit ?? 50}
  `;
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    entity: r.entity,
    entityId: r.entity_id,
    actorEmail: r.email,
    before: r.before,
    after: r.after,
    createdAt: r.created_at,
  }));
}
