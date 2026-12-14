import { currentPeriod, formatUsd } from "@tbs/core";
import { getParentMemberships, getPortalView, listFamilyDocuments } from "@tbs/db";
import { redirect } from "next/navigation";
import { AccessDenied } from "@/components/access-denied";
import { DocumentsPanel } from "@/components/documents-panel";
import { InvoiceStatus, PaymentStatus } from "@/components/status";
import { getUserId } from "@/lib/auth";
import { cardMode } from "@/lib/cards";
import { db } from "@/lib/db";
import { serverEnv } from "@/lib/env";
import { signOut } from "../login/actions";
import { Panel } from "../monitor/ui";
import { AutoRefresh, PayNowButton } from "./portal-actions";
import { UpdateCard } from "./update-card";

export const metadata = { title: "My account · Tuition Billing Sandbox" };

const CARD_LABEL = {
  visa: "Visa •••• 4242 (test card)",
  decline: "Visa •••• 0341 (test card that is always declined)",
  card: "Card on file",
} as const;

export default async function PortalPage() {
  const userId = await getUserId();
  if (!userId) redirect("/login?next=%2Fportal");
  // One family per parent in this sandbox; a parent of several would get a family switcher.
  const [membership] = await getParentMemberships(db(), userId);
  if (!membership) {
    return (
      <AccessDenied
        title="Parents only"
        message="The family portal is for parents. Staff manage families from the Families page."
      />
    );
  }
  const [view, documents] = await Promise.all([
    getPortalView(db(), membership.familyId),
    listFamilyDocuments(db(), membership.familyId),
  ]);
  const mode = cardMode();
  const anyProcessing = view.openInvoices.some((i) => i.chargeState === "processing");

  return (
    <>
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-6 px-6 py-3 text-sm">
          <span>
            <span className="font-semibold">{membership.schoolName}</span>
            <span className="ml-2 text-slate-600">{view.familyName}</span>
          </span>
          <form action={signOut}>
            <button type="submit" className="text-slate-600 hover:text-slate-900">
              Sign out
            </button>
          </form>
        </div>
      </header>
      <main className="mx-auto flex max-w-4xl flex-col gap-5 px-6 py-8">
        <AutoRefresh active={anyProcessing} />
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h1 className="text-2xl font-semibold tracking-tight">My account</h1>
          <div className="text-right">
            <div className="text-xs uppercase tracking-wide text-slate-500">Balance due</div>
            <div className="text-3xl font-semibold tabular-nums" data-testid="portal-balance">
              {formatUsd(view.balanceCents)}
            </div>
          </div>
        </div>

        <Panel title="Open invoices">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="py-1.5">Month</th>
                <th className="py-1.5">Status</th>
                <th className="py-1.5">Due</th>
                <th className="py-1.5 text-right">Amount</th>
                <th className="py-1.5" />
              </tr>
            </thead>
            <tbody>
              {view.openInvoices.map((inv) => (
                <tr
                  key={inv.id}
                  className="border-t border-slate-100"
                  data-testid={`open-invoice-${inv.period}`}
                >
                  <td className="py-2 font-medium">{inv.period}</td>
                  <td className="py-2">
                    <InvoiceStatus status={inv.status} />
                  </td>
                  <td className="py-2 text-slate-600">{inv.dueDate}</td>
                  <td className="py-2 text-right tabular-nums">{formatUsd(inv.totalCents)}</td>
                  <td className="py-2 text-right">
                    {inv.chargeState === "processing" ? (
                      <span role="status" className="text-sm text-blue-800">
                        Payment processing…
                      </span>
                    ) : inv.status === "past_due" || inv.chargeState === "scheduled" ? (
                      <span className="flex items-center justify-end gap-3">
                        {inv.chargeState === "scheduled" ? (
                          <span className="text-xs text-slate-500">Retry scheduled</span>
                        ) : null}
                        <PayNowButton
                          invoiceId={inv.id}
                          period={inv.period}
                          disabled={view.card === null}
                        />
                      </span>
                    ) : (
                      <span className="text-xs text-slate-500">Charged automatically</span>
                    )}
                  </td>
                </tr>
              ))}
              {view.openInvoices.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-2 text-slate-500">
                    Nothing to pay. Thank you!
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </Panel>

        <div className="grid gap-5 md:grid-cols-2">
          <Panel title="Payment method">
            <p className="mb-3 text-sm" data-testid="card-on-file">
              {view.card ? CARD_LABEL[view.card] : "No card on file"}
            </p>
            <UpdateCard
              mode={mode}
              publishableKey={serverEnv().NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? null}
            />
          </Panel>

          <Panel title="Students">
            <ul className="flex flex-col gap-1 text-sm">
              {view.students.map((s) => (
                <li key={s.id}>
                  <span className="font-medium">
                    {s.firstName} {s.lastName}
                  </span>{" "}
                  <span className="text-slate-600">
                    grade {s.grade}
                    {s.planName ? ` · ${s.planName}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </Panel>
        </div>

        <DocumentsPanel
          documents={documents.documents}
          pendingPeriods={documents.pendingStatementPeriods}
          generateUrl="/api/portal/statements"
          currentPeriod={currentPeriod(new Date(), membership.timezone)}
        />

        <Panel title="Payment history">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="py-1.5">Date</th>
                <th className="py-1.5">Month</th>
                <th className="py-1.5">Status</th>
                <th className="py-1.5 text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {view.payments.map((p) => (
                <tr
                  key={p.id}
                  className="border-t border-slate-100"
                  data-testid={`payment-${p.period}`}
                >
                  <td className="whitespace-nowrap py-1.5 text-slate-600">
                    {p.createdAt.toLocaleString("en-US", {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </td>
                  <td className="py-1.5">{p.period}</td>
                  <td className="py-1.5">
                    <PaymentStatus status={p.status} />
                    {p.failureMessage ? (
                      <span className="ml-2 text-xs text-slate-500">{p.failureMessage}</span>
                    ) : null}
                  </td>
                  <td className="py-1.5 text-right tabular-nums">{formatUsd(p.amountCents)}</td>
                </tr>
              ))}
              {view.payments.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-2 text-slate-500">
                    No payments yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </Panel>
        <p className="text-xs text-slate-500">
          Invoice statuses: <InvoiceStatus status="open" /> charged on the due date,{" "}
          <InvoiceStatus status="past_due" /> automatic retries are used up — use Pay now after
          updating your card.
        </p>
      </main>
    </>
  );
}
