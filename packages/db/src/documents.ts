import {
  currentPeriod,
  NotFoundError,
  parsePeriod,
  ValidationError,
  type Cents,
  type StatementEntryInput,
  type StatementEntryKind,
} from "@tbs/core";
import type { Db, Tx } from "./client";
import { documentStatementPdfKey, JOB_TYPES } from "./jobs";
import { enqueue, type EnqueueResult } from "./queue";
import { toCents } from "./util";

export type DocumentKind = "invoice" | "statement";

export interface FamilyDocument {
  id: string;
  schoolId: string;
  familyId: string;
  kind: DocumentKind;
  period: string;
  invoiceId: string | null;
  storagePath: string;
  version: number;
  byteSize: number;
  generatedAt: Date;
}

interface DocumentRow {
  id: string;
  school_id: string;
  family_id: string;
  kind: DocumentKind;
  period: string;
  invoice_id: string | null;
  storage_path: string;
  version: number;
  byte_size: number;
  generated_at: Date;
}

const toDocument = (r: DocumentRow): FamilyDocument => ({
  id: r.id,
  schoolId: r.school_id,
  familyId: r.family_id,
  kind: r.kind,
  period: r.period,
  invoiceId: r.invoice_id,
  storagePath: r.storage_path,
  version: r.version,
  byteSize: r.byte_size,
  generatedAt: r.generated_at,
});

const DOCUMENT_COLUMNS =
  "id, school_id, family_id, kind, period, invoice_id, storage_path, version, byte_size, generated_at";

/** A document by id (for the download route, which checks access on school_id / family_id before signing). */
export async function getDocument(db: Db, id: string): Promise<FamilyDocument | null> {
  const [row] = await db<DocumentRow[]>`
    select ${db.unsafe(DOCUMENT_COLUMNS)} from public.documents where id = ${id}
  `;
  return row ? toDocument(row) : null;
}

/**
 * The document, only if `userId` may read it: staff (admin/accountant) of its school, or a parent of its family.
 * Anything else is null, so the route answers 404 without revealing that the document exists.
 */
export async function getDocumentForUser(
  db: Db,
  input: { documentId: string; userId: string },
): Promise<FamilyDocument | null> {
  const [row] = await db<DocumentRow[]>`
    select ${db.unsafe(
      DOCUMENT_COLUMNS.split(", ")
        .map((c) => `d.${c}`)
        .join(", "),
    )}
    from public.documents d
    where d.id = ${input.documentId}
      and exists (
        select 1 from public.memberships m
        where m.profile_id = ${input.userId}
          and ((m.role in ('admin', 'accountant') and m.school_id = d.school_id)
               or (m.role = 'parent' and m.family_id = d.family_id))
      )
  `;
  return row ? toDocument(row) : null;
}

export interface FamilyDocuments {
  /** Statements first (newest period first), then invoices (newest period first). */
  documents: FamilyDocument[];
  /** Periods with a statement job still queued or running (the page refreshes until they land). */
  pendingStatementPeriods: string[];
}

export async function listFamilyDocuments(db: Db, familyId: string): Promise<FamilyDocuments> {
  const rows = await db<DocumentRow[]>`
    select ${db.unsafe(DOCUMENT_COLUMNS)} from public.documents
    where family_id = ${familyId}
    order by kind desc, period desc, created_at desc
  `;
  const pending = await db<{ period: string }[]>`
    select distinct payload ->> 'period' as period from public.jobs
    where type = ${JOB_TYPES.documentStatementPdf} and status in ('queued', 'running')
      and payload ->> 'familyId' = ${familyId}
    order by 1 desc
  `;
  return { documents: rows.map(toDocument), pendingStatementPeriods: pending.map((p) => p.period) };
}

// ---------------------------------------------------------------------------------------------------------
// Invoice PDFs.
// ---------------------------------------------------------------------------------------------------------

export interface InvoicePdfSource {
  schoolId: string;
  familyId: string;
  schoolName: string;
  timeZone: string;
  familyName: string;
  billingEmail: string;
  invoiceId: string;
  period: string;
  dueDate: string;
  lines: { description: string; amountCents: Cents }[];
  subtotalCents: Cents;
  discountCents: Cents;
  totalCents: Cents;
  createdAt: Date;
}

export async function loadInvoicePdfSource(
  db: Db | Tx,
  invoiceId: string,
): Promise<InvoicePdfSource> {
  const [inv] = await db<
    {
      id: string;
      school_id: string;
      family_id: string;
      school_name: string;
      timezone: string;
      family_name: string;
      billing_email: string;
      period: string;
      due_date: string;
      subtotal_cents: string;
      discount_cents: string;
      total_cents: string;
      created_at: Date;
    }[]
  >`
    select i.id, i.school_id, i.family_id, s.name as school_name, s.timezone, f.name as family_name, f.billing_email,
           i.period, i.due_date::text as due_date, i.subtotal_cents, i.discount_cents, i.total_cents, i.created_at
    from public.invoices i
    join public.families f on f.id = i.family_id
    join public.schools s on s.id = i.school_id
    where i.id = ${invoiceId}
  `;
  if (!inv) throw new NotFoundError(`invoice ${invoiceId} not found`);
  const lines = await db<{ description: string; amount_cents: string }[]>`
    select description, amount_cents from public.invoice_lines where invoice_id = ${invoiceId} order by position
  `;
  return {
    schoolId: inv.school_id,
    familyId: inv.family_id,
    schoolName: inv.school_name,
    timeZone: inv.timezone,
    familyName: inv.family_name,
    billingEmail: inv.billing_email,
    invoiceId: inv.id,
    period: inv.period,
    dueDate: inv.due_date,
    lines: lines.map((l) => ({
      description: l.description,
      amountCents: toCents(l.amount_cents, "invoice line"),
    })),
    subtotalCents: toCents(inv.subtotal_cents, "subtotal"),
    discountCents: toCents(inv.discount_cents, "discount"),
    totalCents: toCents(inv.total_cents, "total"),
    createdAt: inv.created_at,
  };
}

export interface StoredFile {
  storagePath: string;
  byteSize: number;
  sha256: string;
  generatedAt: Date;
}

/** Point the invoice's document row at its PDF (insert, or refresh after a re-render: same path, same bytes). */
export async function saveInvoiceDocument(
  db: Db | Tx,
  input: { schoolId: string; familyId: string; invoiceId: string; period: string } & StoredFile,
): Promise<FamilyDocument> {
  const [row] = await db<DocumentRow[]>`
    insert into public.documents
      (school_id, family_id, kind, period, invoice_id, storage_path, version, byte_size, sha256, generated_at)
    values (${input.schoolId}, ${input.familyId}, 'invoice', ${input.period}, ${input.invoiceId}, ${input.storagePath},
            1, ${input.byteSize}, ${input.sha256}, ${input.generatedAt})
    on conflict (invoice_id) do update
      set storage_path = excluded.storage_path, byte_size = excluded.byte_size, sha256 = excluded.sha256,
          generated_at = excluded.generated_at
    returning ${db.unsafe(DOCUMENT_COLUMNS)}
  `;
  return toDocument(row!);
}

// ---------------------------------------------------------------------------------------------------------
// Statements.
// ---------------------------------------------------------------------------------------------------------

/**
 * Receivable-account facts of a family for one month of the school's calendar (boundaries in the school's time
 * zone). Sums happen in Postgres; the statement itself is built by `buildStatement` in @tbs/core.
 */
export interface StatementSource {
  schoolId: string;
  familyId: string;
  schoolName: string;
  timeZone: string;
  familyName: string;
  billingEmail: string;
  period: string;
  openingBalanceCents: Cents;
  entries: StatementEntryInput[];
  /** Receivable lines posted before the period's end: the statement's "version fingerprint". */
  ledgerLineCount: number;
}

export async function loadStatementSource(
  db: Db | Tx,
  familyId: string,
  period: string,
): Promise<StatementSource> {
  parsePeriod(period);
  const [head] = await db<
    {
      school_id: string;
      school_name: string;
      timezone: string;
      family_name: string;
      billing_email: string;
      opening_cents: string;
      line_count: number;
    }[]
  >`
    with f as (
      select f.id, f.school_id, f.name, f.billing_email, s.name as school_name, s.timezone
      from public.families f join public.schools s on s.id = f.school_id
      where f.id = ${familyId}
    ),
    b as (
      select (to_date(${period}, 'YYYY-MM')::timestamp at time zone f.timezone) as start_at,
             ((to_date(${period}, 'YYYY-MM') + interval '1 month')::timestamp at time zone f.timezone) as end_at
      from f
    ),
    ar as (
      select l.amount_cents, e.created_at
      from public.ledger_accounts a
      join public.journal_lines l on l.account_id = a.id
      join public.journal_entries e on e.id = l.entry_id
      where a.family_id = ${familyId} and a.code = 'accounts_receivable'
    )
    select f.school_id, f.school_name, f.timezone, f.name as family_name, f.billing_email,
           coalesce((select sum(amount_cents) from ar, b where ar.created_at < b.start_at), 0)::text as opening_cents,
           (select count(*) from ar, b where ar.created_at < b.end_at)::int as line_count
    from f
  `;
  if (!head) throw new NotFoundError(`family ${familyId} not found`);

  const rows = await db<
    { kind: StatementEntryKind; memo: string | null; created_at: Date; amount_cents: string }[]
  >`
    with b as (
      select (to_date(${period}, 'YYYY-MM')::timestamp at time zone ${head.timezone}) as start_at,
             ((to_date(${period}, 'YYYY-MM') + interval '1 month')::timestamp at time zone ${head.timezone}) as end_at
    )
    select e.kind, e.memo, e.created_at, l.amount_cents
    from public.ledger_accounts a
    join public.journal_lines l on l.account_id = a.id
    join public.journal_entries e on e.id = l.entry_id
    cross join b
    where a.family_id = ${familyId} and a.code = 'accounts_receivable'
      and e.created_at >= b.start_at and e.created_at < b.end_at
    order by e.created_at, e.id, l.id
  `;
  return {
    schoolId: head.school_id,
    familyId,
    schoolName: head.school_name,
    timeZone: head.timezone,
    familyName: head.family_name,
    billingEmail: head.billing_email,
    period,
    openingBalanceCents: toCents(head.opening_cents, "opening balance"),
    entries: rows.map((r) => ({
      postedAt: r.created_at,
      kind: r.kind,
      memo: r.memo,
      amountCents: toCents(r.amount_cents, "statement line"),
    })),
    ledgerLineCount: head.line_count,
  };
}

/**
 * Serialise statement generation per family and period for the rest of the transaction (two jobs for the same month
 * — e.g. v1 still running when v2 is requested — must not both write "the next version").
 */
export async function lockStatement(
  tx: Tx,
  familyId: string,
  period: string,
): Promise<(FamilyDocument & { ledgerLineCount: number }) | null> {
  await tx`select pg_advisory_xact_lock(hashtextextended(${`statement:${familyId}:${period}`}, 0))`;
  const [row] = await tx<(DocumentRow & { ledger_line_count: number })[]>`
    select ${tx.unsafe(DOCUMENT_COLUMNS)}, ledger_line_count from public.documents
    where family_id = ${familyId} and period = ${period} and kind = 'statement'
  `;
  return row ? { ...toDocument(row), ledgerLineCount: row.ledger_line_count } : null;
}

/** Point the family's statement for the period at a new version. Call inside `lockStatement`'s transaction. */
export async function saveStatementDocument(
  tx: Tx,
  input: {
    schoolId: string;
    familyId: string;
    period: string;
    version: number;
    ledgerLineCount: number;
  } & StoredFile,
): Promise<FamilyDocument> {
  const [row] = await tx<DocumentRow[]>`
    insert into public.documents
      (school_id, family_id, kind, period, storage_path, version, ledger_line_count, byte_size, sha256, generated_at)
    values (${input.schoolId}, ${input.familyId}, 'statement', ${input.period}, ${input.storagePath},
            ${input.version}, ${input.ledgerLineCount}, ${input.byteSize}, ${input.sha256}, ${input.generatedAt})
    on conflict (family_id, period) where kind = 'statement' do update
      set storage_path = excluded.storage_path, version = excluded.version,
          ledger_line_count = excluded.ledger_line_count, byte_size = excluded.byte_size, sha256 = excluded.sha256,
          generated_at = excluded.generated_at
    returning ${tx.unsafe(DOCUMENT_COLUMNS)}
  `;
  return toDocument(row!);
}

export interface RequestStatementInput {
  familyId: string;
  period: string;
  /** Staff member or parent (profile id) who asked. */
  requestedBy: string | null;
  now: Date;
}

/**
 * Enqueue `document.statement_pdf`. The key includes the count of receivable lines up to the period end, so
 * repeated clicks with nothing new return the same job, and new activity produces a new version. Periods after the
 * school's current month are rejected (nothing to state yet).
 */
export async function requestStatement(
  db: Db,
  input: RequestStatementInput,
): Promise<EnqueueResult & { ledgerLineCount: number }> {
  parsePeriod(input.period);
  const source = await loadStatementSource(db, input.familyId, input.period);
  if (input.period > currentPeriod(input.now, source.timeZone)) {
    throw new ValidationError(`period ${input.period} has not started yet`);
  }
  const result = await enqueue(db, {
    type: JOB_TYPES.documentStatementPdf,
    schoolId: source.schoolId,
    payload: { familyId: input.familyId, period: input.period, requestedBy: input.requestedBy },
    idempotencyKey: documentStatementPdfKey(input.familyId, input.period, source.ledgerLineCount),
    now: input.now,
  });
  return { ...result, ledgerLineCount: source.ledgerLineCount };
}
