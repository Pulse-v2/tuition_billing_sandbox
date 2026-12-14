import { currentPeriod } from "@tbs/core";
import { requireStaffPage } from "@/lib/auth";
import { StaffHeader } from "../staff-header";
import { BillingForm } from "./billing-form";

export const metadata = { title: "Billing · Tuition Billing Sandbox" };

export default async function BillingPage() {
  const { staff } = await requireStaffPage("/billing");

  if (!staff) {
    return (
      <main className="mx-auto max-w-2xl px-6 py-24">
        <h1 className="text-2xl font-semibold">Staff only</h1>
        <p className="mt-2 text-slate-600">
          Billing is available to school admins and accountants.
        </p>
      </main>
    );
  }

  return (
    <>
      <StaffHeader schoolName={staff.schoolName} role={staff.role} active="billing" />
      <main className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Billing</h1>
          <p className="mt-1 text-sm text-slate-600">
            Queues a billing run that creates one invoice per active family for the month. Safe to
            run again: families already billed for the period are skipped. The worker also schedules
            this automatically from the school&apos;s billing day.
          </p>
        </div>
        <BillingForm defaultPeriod={currentPeriod(new Date(), staff.timezone)} />
      </main>
    </>
  );
}
