import { requireStaffPage } from "@/lib/auth";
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

  const state = await loadMonitorState(staff.schoolId);

  return (
    <>
      <StaffHeader schoolName={staff.schoolName} role={staff.role} active="monitor" wide />
      <main className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Monitor</h1>
          <p className="mt-1 text-sm text-slate-600">
            The job queue for {staff.schoolName}, live. Kill the worker mid-run and watch its jobs
            get reclaimed after the lease expires.
          </p>
        </div>
        <MonitorView
          schoolId={staff.schoolId}
          initialJobs={state.jobs}
          initialHeartbeats={state.heartbeats}
          initialWebhookEvents={state.webhookEvents}
        />
      </main>
    </>
  );
}
