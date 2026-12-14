import { currentPeriod, formatBasisPoints, formatUsd, NotFoundError } from "@tbs/core";
import {
  familyAuditHistory,
  familyStatement,
  getFamilyDetail,
  listDiscounts,
  listFamilyDocuments,
  listFeePlans,
  type AuditEntry,
  type FamilyDetail,
} from "@tbs/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { AccessDenied } from "@/components/access-denied";
import { DocumentsPanel } from "@/components/documents-panel";
import { FamilyStatus, InvoiceStatus, PaymentStatus } from "@/components/status";
import { requireStaffPage } from "@/lib/auth";
import { db } from "@/lib/db";
import { Panel } from "../../monitor/ui";
import { StaffHeader } from "../../staff-header";
import {
  AddStudentForm,
  AdjustmentForm,
  ApplyDiscountForm,
  ChangePlanForm,
  RemoveDiscountButton,
  RetryChargeButton,
} from "./actions";

export const metadata = { title: "Family · Tuition Billing Sandbox" };

const AUDIT_HIDDEN_FIELDS = new Set(["updated_at", "created_at", "id", "school_id"]);

/** "amount_cents: 125000 → 99000, active: true → false" for an update; the key fields for an insert or delete. */
function auditSummary(entry: AuditEntry): string {
  const before = (entry.before ?? {}) as Record<string, unknown>;
  const after = (entry.after ?? {}) as Record<string, unknown>;
  const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
  if (entry.action === "update") {
    return Object.keys(after)
      .filter(
        (k) =>
          !AUDIT_HIDDEN_FIELDS.has(k) && JSON.stringify(before[k]) !== JSON.stringify(after[k]),
      )
      .map((k) => `${k}: ${show(before[k])} → ${show(after[k])}`)
      .join(", ");
  }
  const row = entry.action === "insert" ? after : before;
  const keys = [
    "name",
    "first_name",
    "last_name",
    "reason",
    "amount_cents",
    "fee_plan_id",
    "discount_id",
    "starts_on",
  ];
  return keys
    .filter((k) => row[k] !== undefined && row[k] !== null)
    .map((k) => `${k}: ${show(row[k])}`)
    .join(", ");
}

function discountValue(d: { kind: "percent" | "fixed"; value: number }): string {
  return d.kind === "percent" ? formatBasisPoints(d.value) : formatUsd(d.value);
}

export default async function FamilyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { staff } = await requireStaffPage(`/families/${id}`);
  if (!staff) {
    return (
      <AccessDenied
        title="Staff only"
        message="Family records are available to school admins and accountants."
      />
    );
  }
  if (!z.guid().safeParse(id).success) notFound();

  let family: FamilyDetail;
  try {
    family = await getFamilyDetail(db(), { schoolId: staff.schoolId, familyId: id });
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
  const [statement, audit, plans, discounts, documents] = await Promise.all([
    familyStatement(db(), family.id),
    familyAuditHistory(db(), { schoolId: staff.schoolId, familyId: family.id }),
    listFeePlans(db(), staff.schoolId),
    listDiscounts(db(), staff.schoolId),
    listFamilyDocuments(db(), family.id),
  ]);

  const isAdmin = staff.role === "admin";
  const tz = staff.timezone;
  const dateTime = (d: Date) =>
    d.toLocaleString("en-US", { timeZone: tz, dateStyle: "medium", timeStyle: "short" });
  const today = new Date().toLocaleDateString("en-CA", { timeZone: tz });
  const planOptions = plans
    .filter((p) => p.active)
    .map((p) => ({ id: p.id, label: `${p.name} — ${formatUsd(p.amountCents)}/mo` }));
  const discountOptions = discounts
    .filter((d) => d.active)
    .map((d) => ({ id: d.id, label: `${d.name} (${discountValue(d)})` }));
  const studentOptions = family.students.map((s) => ({
    id: s.id,
    label: `${s.firstName} ${s.lastName}`,
  }));

  return (
    <>
      <StaffHeader schoolName={staff.schoolName} role={staff.role} active="families" wide />
      <main className="mx-auto flex max-w-7xl flex-col gap-5 px-6 py-8">
        <p className="text-sm">
          <Link href="/families" className="text-slate-600 underline underline-offset-4">
            ← Families
          </Link>
        </p>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-3 text-2xl font-semibold tracking-tight">
              {family.name} <FamilyStatus status={family.status} />
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              {family.billingEmail}
              {family.phone ? ` · ${family.phone}` : ""} ·{" "}
              {family.hasCard ? "card on file" : "no card on file"}
            </p>
          </div>
          <div className="text-right">
            <div className="text-xs uppercase tracking-wide text-slate-500">Balance</div>
            <div className="text-3xl font-semibold tabular-nums" data-testid="family-balance">
              {formatUsd(family.balanceCents)}
            </div>
          </div>
        </div>

        <div className="grid gap-5 lg:grid-cols-3">
          <div className="flex flex-col gap-5 lg:col-span-2">
            <Panel title="Students and enrollments">
              <ul className="flex flex-col divide-y divide-slate-100">
                {family.students.map((s) => (
                  <li key={s.id} className="flex flex-col gap-2 py-3 first:pt-0">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="font-medium">
                        {s.firstName} {s.lastName}{" "}
                        <span className="text-sm font-normal text-slate-500">
                          grade {s.grade} · {s.status}
                        </span>
                      </span>
                    </div>
                    <ul className="text-sm text-slate-600">
                      {s.enrollments.map((e) => (
                        <li key={e.id}>
                          {e.feePlanName} ({formatUsd(e.amountCents)}/mo) from {e.startsOn}
                          {e.endsOn ? ` to ${e.endsOn}` : ""}
                        </li>
                      ))}
                      {s.enrollments.length === 0 ? <li>Not enrolled</li> : null}
                    </ul>
                    {isAdmin && planOptions.length > 0 ? (
                      <details>
                        <summary className="cursor-pointer text-sm text-slate-700">
                          Change fee plan
                        </summary>
                        <div className="mt-2">
                          <ChangePlanForm
                            familyId={family.id}
                            studentId={s.id}
                            studentName={`${s.firstName} ${s.lastName}`}
                            plans={planOptions}
                            today={today}
                          />
                        </div>
                      </details>
                    ) : null}
                  </li>
                ))}
                {family.students.length === 0 ? (
                  <li className="text-sm text-slate-500">No students yet.</li>
                ) : null}
              </ul>
              {isAdmin ? (
                <details className="mt-3 border-t border-slate-100 pt-3">
                  <summary className="cursor-pointer text-sm font-medium">Add a student</summary>
                  <div className="mt-3">
                    <AddStudentForm familyId={family.id} plans={planOptions} today={today} />
                  </div>
                </details>
              ) : null}
            </Panel>

            <Panel title="Invoices">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="py-1.5">Period</th>
                    <th className="py-1.5">Status</th>
                    <th className="py-1.5">Due</th>
                    <th className="py-1.5 text-right">Attempts</th>
                    <th className="py-1.5 text-right">Total</th>
                    <th className="py-1.5" />
                  </tr>
                </thead>
                <tbody>
                  {family.invoices.map((inv) => (
                    <tr
                      key={inv.id}
                      className="border-t border-slate-100"
                      data-testid={`invoice-${inv.period}`}
                    >
                      <td className="py-2 align-top font-medium">
                        <details>
                          <summary className="cursor-pointer">{inv.period}</summary>
                          <ul className="mt-1 flex flex-col gap-0.5 text-xs font-normal text-slate-600">
                            {inv.lines.map((line, index) => (
                              <li
                                key={index}
                                className="flex justify-between gap-4 whitespace-nowrap"
                              >
                                <span>{line.description}</span>
                                <span className="tabular-nums">{formatUsd(line.amountCents)}</span>
                              </li>
                            ))}
                          </ul>
                        </details>
                      </td>
                      <td className="py-2">
                        <InvoiceStatus status={inv.status} />
                      </td>
                      <td className="py-2 text-slate-600">{inv.dueDate}</td>
                      <td className="py-2 text-right tabular-nums">{inv.attempts}</td>
                      <td className="py-2 text-right tabular-nums">{formatUsd(inv.totalCents)}</td>
                      <td className="py-2 text-right">
                        {inv.status === "open" || inv.status === "past_due" ? (
                          <RetryChargeButton invoiceId={inv.id} period={inv.period} />
                        ) : null}
                      </td>
                    </tr>
                  ))}
                  {family.invoices.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-2 text-slate-500">
                        No invoices yet.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </Panel>

            <DocumentsPanel
              documents={documents.documents}
              pendingPeriods={documents.pendingStatementPeriods}
              generateUrl={`/api/families/${family.id}/statements`}
              currentPeriod={currentPeriod(new Date(), tz)}
            />

            <Panel title="Ledger statement" aside="Accounts receivable, running balance">
              <div className="max-h-[22rem] overflow-y-auto">
                <table className="w-full text-left text-sm">
                  <thead className="sticky top-0 bg-white text-xs uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="py-1.5">Date</th>
                      <th className="py-1.5">Entry</th>
                      <th className="py-1.5">Memo</th>
                      <th className="py-1.5 text-right">Amount</th>
                      <th className="py-1.5 text-right">Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {statement.map((line, index) => (
                      <tr key={`${line.entryId}:${index}`} className="border-t border-slate-100">
                        <td className="whitespace-nowrap py-1.5 text-slate-600">
                          {dateTime(line.createdAt)}
                        </td>
                        <td className="py-1.5 capitalize">{line.kind}</td>
                        <td className="py-1.5 text-slate-600">{line.memo ?? ""}</td>
                        <td className="py-1.5 text-right tabular-nums">
                          {formatUsd(line.amountCents)}
                        </td>
                        <td className="py-1.5 text-right font-medium tabular-nums">
                          {formatUsd(line.balanceCents)}
                        </td>
                      </tr>
                    ))}
                    {statement.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-2 text-slate-500">
                          No ledger activity yet.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </Panel>

            <Panel title="Payments">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="py-1.5">Date</th>
                    <th className="py-1.5">Invoice</th>
                    <th className="py-1.5">Attempt</th>
                    <th className="py-1.5">Status</th>
                    <th className="py-1.5 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {family.payments.map((p) => (
                    <tr key={p.id} className="border-t border-slate-100">
                      <td className="whitespace-nowrap py-1.5 text-slate-600">
                        {dateTime(p.createdAt)}
                      </td>
                      <td className="py-1.5">{p.period}</td>
                      <td className="py-1.5 tabular-nums">{p.attemptNo}</td>
                      <td className="py-1.5">
                        <PaymentStatus status={p.status} />
                        {p.failureMessage ? (
                          <span className="ml-2 text-xs text-slate-500">{p.failureMessage}</span>
                        ) : null}
                      </td>
                      <td className="py-1.5 text-right tabular-nums">{formatUsd(p.amountCents)}</td>
                    </tr>
                  ))}
                  {family.payments.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-2 text-slate-500">
                        No payments yet.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </Panel>
          </div>

          <div className="flex flex-col gap-5">
            <Panel title="Manual adjustment">
              <AdjustmentForm familyId={family.id} />
            </Panel>

            <Panel title="Guardians">
              <ul className="flex flex-col gap-1 text-sm">
                {family.guardians.map((g) => (
                  <li key={g.id}>
                    <span className="font-medium">{g.name}</span>
                    {g.isPrimary ? (
                      <span className="ml-1 text-xs text-slate-500">(primary)</span>
                    ) : null}
                    <div className="text-slate-600">
                      {[g.email, g.phone].filter(Boolean).join(" · ")}
                    </div>
                  </li>
                ))}
                {family.guardians.length === 0 ? (
                  <li className="text-slate-500">No guardians.</li>
                ) : null}
              </ul>
            </Panel>

            <Panel title="Discounts">
              <ul className="mb-3 flex flex-col gap-1 text-sm">
                {family.discounts.map((d) => (
                  <li
                    key={`${d.discountId}:${d.studentId ?? ""}`}
                    className="flex items-start justify-between gap-2"
                  >
                    <span>
                      {d.name} ({discountValue(d)}) — {d.studentName ?? "whole family"}
                    </span>
                    <RemoveDiscountButton
                      familyId={family.id}
                      discountId={d.discountId}
                      studentId={d.studentId}
                      label={`${d.name} for ${d.studentName ?? "the family"}`}
                    />
                  </li>
                ))}
                {family.discounts.length === 0 ? (
                  <li className="text-slate-500">None applied.</li>
                ) : null}
              </ul>
              {discountOptions.length > 0 ? (
                <ApplyDiscountForm
                  familyId={family.id}
                  discounts={discountOptions}
                  students={studentOptions}
                />
              ) : null}
            </Panel>

            <Panel title="Audit history" label="Audit history">
              <ol
                className="flex max-h-[28rem] flex-col gap-2 overflow-y-auto text-sm"
                data-testid="audit-history"
              >
                {audit.map((a) => (
                  <li key={a.id} className="border-b border-slate-100 pb-2 last:border-0">
                    <div className="flex justify-between gap-2 text-xs text-slate-500">
                      <span>{dateTime(a.createdAt)}</span>
                      <span>{a.actorEmail ?? "system"}</span>
                    </div>
                    <div>
                      <span className="font-medium">
                        {a.action} {a.entity}
                      </span>{" "}
                      <span className="break-words text-slate-600">{auditSummary(a)}</span>
                    </div>
                  </li>
                ))}
                {audit.length === 0 ? (
                  <li className="text-slate-500">No changes recorded.</li>
                ) : null}
              </ol>
            </Panel>
          </div>
        </div>
      </main>
    </>
  );
}
