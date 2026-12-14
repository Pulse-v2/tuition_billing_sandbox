import { formatBasisPoints, formatUsd } from "@tbs/core";
import { listDiscounts } from "@tbs/db";
import { AccessDenied } from "@/components/access-denied";
import { requireStaffPage } from "@/lib/auth";
import { db } from "@/lib/db";
import { Badge } from "../../monitor/ui";
import { StaffHeader } from "../../staff-header";
import { SettingsNav } from "../settings-nav";
import { CreateDiscountForm, ToggleDiscountButton } from "./discount-forms";

export const metadata = { title: "Discounts · Tuition Billing Sandbox" };

export default async function DiscountsPage() {
  const { staff } = await requireStaffPage("/settings/discounts");
  if (!staff) {
    return (
      <AccessDenied
        title="Staff only"
        message="Discounts are available to school admins and accountants."
      />
    );
  }
  const discounts = await listDiscounts(db(), staff.schoolId);
  const isAdmin = staff.role === "admin";

  return (
    <>
      <StaffHeader schoolName={staff.schoolName} role={staff.role} active="settings" wide />
      <main className="mx-auto flex max-w-5xl flex-col gap-5 px-6 py-8">
        <h1 className="text-2xl font-semibold tracking-tight">Fee plans &amp; discounts</h1>
        <SettingsNav active="discounts" />
        {!isAdmin ? (
          <p className="text-sm text-slate-600" role="note">
            Read only: only admins can create or change discounts. Staff apply them on a family
            page.
          </p>
        ) : null}
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2">Name</th>
                <th className="px-3 py-2">Scope</th>
                <th className="px-3 py-2 text-right">Value</th>
                <th className="px-3 py-2">Rule</th>
                <th className="px-3 py-2">Status</th>
                {isAdmin ? <th className="px-3 py-2" /> : null}
              </tr>
            </thead>
            <tbody>
              {discounts.map((d) => (
                <tr key={d.id} className="border-b border-slate-100 last:border-0">
                  <td className="px-3 py-2 font-medium">{d.name}</td>
                  <td className="px-3 py-2 capitalize">{d.scope}</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {d.kind === "percent" ? formatBasisPoints(d.value) : formatUsd(d.value)}
                  </td>
                  <td className="px-3 py-2 text-slate-600">
                    {d.appliesFromChild ? `from child ${d.appliesFromChild}` : "—"}
                  </td>
                  <td className="px-3 py-2">
                    <Badge tone={d.active ? "ok" : "idle"}>
                      {d.active ? "active" : "inactive"}
                    </Badge>
                  </td>
                  {isAdmin ? (
                    <td className="px-3 py-2 text-right">
                      <ToggleDiscountButton id={d.id} name={d.name} active={d.active} />
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {isAdmin ? (
          <section
            aria-label="New discount"
            className="rounded-lg border border-slate-200 bg-white p-5"
          >
            <h2 className="mb-3 font-semibold">New discount</h2>
            <CreateDiscountForm />
          </section>
        ) : null}
      </main>
    </>
  );
}
