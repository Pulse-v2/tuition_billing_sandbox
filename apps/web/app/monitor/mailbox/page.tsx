import { listMailbox, listOutbox } from "@tbs/db";
import Link from "next/link";
import { AccessDenied } from "@/components/access-denied";
import { requireStaffPage } from "@/lib/auth";
import { db } from "@/lib/db";
import { StaffHeader } from "../../staff-header";
import { Badge, Panel } from "../ui";
import { LiveRefresh } from "./live-refresh";

export const metadata = { title: "Mailbox · Tuition Billing Sandbox" };
export const dynamic = "force-dynamic";

const TEMPLATE_LABEL: Record<string, string> = {
  invoice_issued: "invoice issued",
  payment_succeeded: "payment received",
  payment_failed: "payment failed",
  past_due: "past due",
  balance_reminder: "balance reminder",
};

/**
 * Demo inbox: what the fake email/SMS providers delivered for this school, newest first, and the outbox of
 * notifications still waiting (pending, retrying during a provider outage, or failed for good).
 */
export default async function MailboxPage() {
  const { staff } = await requireStaffPage("/monitor/mailbox");
  if (!staff) {
    return (
      <AccessDenied
        title="Staff only"
        message="The mailbox is available to school admins and accountants."
      />
    );
  }
  const [messages, outbox] = await Promise.all([
    listMailbox(db(), { schoolId: staff.schoolId, limit: 200 }),
    listOutbox(db(), { schoolId: staff.schoolId, limit: 200 }),
  ]);
  const at = (d: Date) =>
    d.toLocaleString("en-US", {
      timeZone: staff.timezone,
      dateStyle: "medium",
      timeStyle: "medium",
    });

  return (
    <>
      <StaffHeader schoolName={staff.schoolName} role={staff.role} active="monitor" wide />
      <main className="mx-auto flex max-w-7xl flex-col gap-5 px-6 py-8">
        <p className="text-sm">
          <Link href="/monitor" className="text-slate-600 underline underline-offset-4">
            ← Monitor
          </Link>
        </p>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Mailbox</h1>
            <p className="mt-1 text-sm text-slate-600">
              Emails and SMS the demo providers delivered to families. Nothing leaves this sandbox.
            </p>
          </div>
          <LiveRefresh schoolId={staff.schoolId} />
        </div>

        <Panel title={`Outbox (${outbox.length})`} label="Outbox">
          {outbox.length === 0 ? (
            <p className="text-sm text-slate-500">
              Nothing waiting: every notification has been delivered.
            </p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="py-1.5">Message</th>
                  <th className="py-1.5">To</th>
                  <th className="py-1.5">Status</th>
                  <th className="py-1.5 text-right">Attempts</th>
                  <th className="py-1.5">Next attempt</th>
                  <th className="py-1.5">Last error</th>
                </tr>
              </thead>
              <tbody>
                {outbox.map((n) => (
                  <tr key={n.id} className="border-t border-slate-100" data-testid="outbox-row">
                    <td className="py-1.5">
                      {n.channel.toUpperCase()} · {TEMPLATE_LABEL[n.template] ?? n.template}
                      <div className="text-xs text-slate-500">{n.familyName}</div>
                    </td>
                    <td className="py-1.5 text-slate-600">{n.to}</td>
                    <td className="py-1.5">
                      <Badge
                        tone={
                          n.status === "failed" ? "bad" : n.status === "retrying" ? "warn" : "idle"
                        }
                      >
                        {n.status}
                      </Badge>
                    </td>
                    <td className="py-1.5 text-right tabular-nums">{n.attempts}</td>
                    <td className="py-1.5 text-slate-600">
                      {n.nextAttemptAt ? at(n.nextAttemptAt) : "—"}
                    </td>
                    <td
                      className="max-w-xs truncate py-1.5 text-xs text-slate-500"
                      title={n.lastError ?? undefined}
                    >
                      {n.lastError ?? ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        <Panel title={`Delivered (${messages.length})`} label="Delivered">
          {messages.length === 0 ? (
            <p className="text-sm text-slate-500">
              No messages yet. Run billing to send invoice emails.
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-slate-100">
              {messages.map((m) => (
                <li key={m.id} data-testid="mailbox-message">
                  <details className="py-2">
                    <summary className="flex cursor-pointer flex-wrap items-baseline justify-between gap-2 text-sm">
                      <span>
                        <Badge tone={m.channel === "email" ? "running" : "idle"}>{m.channel}</Badge>{" "}
                        <span className="font-medium">{m.subject ?? m.body.slice(0, 80)}</span>
                        <span className="ml-2 text-slate-500">
                          to {m.to} · {m.familyName} · {TEMPLATE_LABEL[m.template] ?? m.template}
                        </span>
                      </span>
                      <span className="text-xs text-slate-500">{at(m.createdAt)}</span>
                    </summary>
                    <pre className="mt-2 whitespace-pre-wrap rounded-md bg-slate-50 p-3 font-sans text-sm text-slate-800">
                      {m.body}
                    </pre>
                    <p className="mt-1 text-xs text-slate-400">
                      Provider message id {m.providerMessageId}
                    </p>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </main>
    </>
  );
}
