import Link from "next/link";
import { requireStaffPage } from "@/lib/auth";
import { serverEnv } from "@/lib/env";
import { StaffHeader } from "../staff-header";
import { loadMonitorState } from "./load-state";
import { MonitorView } from "./monitor-view";

export const metadata = { title: "Monitor · Tuition Billing Sandbox" };
export const dynamic = "force-dynamic";

export default async function MonitorPage() {
  const { staff } = await requireStaffPage("/monitor");

  if (!staff) {
    return (
      <main className="mx-auto max-w-2xl px-6 py-24">
        <h1 className="text-2xl font-semibold">Staff only</h1>
        <p className="mt-2 text-slate-600">
          The Monitor is available to school admins and accountants.
        </p>
      </main>
    );
  }

  const state = await loadMonitorState(staff);
  // The Chaos panel is rendered for admins only; the API checks the role (and CHAOS_ENABLED) again.
  const showChaos = staff.role === "admin" && serverEnv().CHAOS_ENABLED;

  return (
    <>
      <StaffHeader schoolName={staff.schoolName} role={staff.role} active="monitor" wide />
      <main className="mx-auto flex max-w-7xl flex-col gap-4 px-6 py-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Monitor</h1>
            <p className="mt-1 text-sm text-slate-600">
              {staff.schoolName}, live: jobs, Stripe webhooks and the ledger as they happen.
              {showChaos
                ? " Use the Chaos panel to break things and watch the system recover."
                : ""}
            </p>
          </div>
          <Link
            href="/monitor/mailbox"
            className="text-sm font-medium text-blue-700 hover:underline"
          >
            Mailbox →
          </Link>
        </div>
        <MonitorView schoolId={staff.schoolId} initial={state} showChaos={showChaos} />
      </main>
    </>
  );
}
