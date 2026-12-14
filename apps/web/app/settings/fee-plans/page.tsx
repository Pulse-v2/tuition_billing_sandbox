import { centsToDecimalString, formatUsd } from "@tbs/core";
import { listFeePlans } from "@tbs/db";
import { AccessDenied } from "@/components/access-denied";
import { requireStaffPage } from "@/lib/auth";
import { db } from "@/lib/db";
import { Badge } from "../../monitor/ui";
import { StaffHeader } from "../../staff-header";
import { SettingsNav } from "../settings-nav";
import { CreateFeePlanForm, FeePlanRowActions } from "./fee-plan-forms";

export const metadata = { title: "Fee plans · Tuition Billing Sandbox" };

export default async function FeePlansPage() {
  const { staff } = await requireStaffPage("/settings/fee-plans");
  if (!staff) {
    return (
      <AccessDenied
        title="Staff only"
        message="Fee plans are available to school admins and accountants."
      />
    );
  }
  const plans = await listFeePlans(db(), staff.schoolId);
  const isAdmin = staff.role === "admin";

  return (
    <>
      <StaffHeader schoolName={staff.schoolName} role={staff.role} active="settings" wide />
      <main className="mx-auto flex max-w-5xl flex-col gap-5 px-6 py-8">
        <h1 className="text-2xl font-semibold tracking-tight">Fee plans &amp; discounts</h1>
        <SettingsNav active="fee-plans" />
        {!isAdmin ? (
          <p className="text-sm text-slate-600" role="note">
            Read only: only admins can create or change fee plans.
          </p>
        ) : null}
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2">Name</th>
                <th className="px-3 py-2 text-right">Monthly amount</th>
                <th className="px-3 py-2 text-right">Enrolled</th>
                <th className="px-3 py-2">Status</th>
                {isAdmin ? <th className="px-3 py-2" /> : null}
              </tr>
            </thead>
            <tbody>
              {plans.map((p) => (
                <tr key={p.id} className="border-b border-slate-100 last:border-0">
                  <td className="px-3 py-2 font-medium">{p.name}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatUsd(p.amountCents)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{p.enrolledStudents}</td>
                  <td className="px-3 py-2">
                    <Badge tone={p.active ? "ok" : "idle"}>
                      {p.active ? "active" : "inactive"}
                    </Badge>
                  </td>
                  {isAdmin ? (
                    <td className="px-3 py-2 text-right">
                      <FeePlanRowActions
                        id={p.id}
                        name={p.name}
                        amount={centsToDecimalString(p.amountCents)}
                        active={p.active}
                      />
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {isAdmin ? (
          <section
            aria-label="New fee plan"
            className="rounded-lg border border-slate-200 bg-white p-5"
          >
            <h2 className="mb-3 font-semibold">New fee plan</h2>
            <CreateFeePlanForm />
          </section>
        ) : null}
      </main>
    </>
  );
}
