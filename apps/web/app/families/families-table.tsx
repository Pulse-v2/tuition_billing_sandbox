"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { errorClass, noticeClass, secondaryButton } from "@/components/form-styles";
import { useHydrated } from "@/components/use-hydrated";
import { sendJson } from "@/components/send-json";
import { Badge } from "../monitor/ui";

export interface FamilyRowView {
  id: string;
  name: string;
  billingEmail: string;
  studentNames: string;
  balance: string;
  owes: boolean;
  hasPastDue: boolean;
  added: string;
  status: ReactNode;
}

interface ReminderResult {
  enqueued: number;
  alreadySent: number;
  skipped: number;
}

/** The families table with row selection and the bulk "Send reminder" action. */
export function FamiliesTable({
  rows,
  headers,
}: {
  rows: FamilyRowView[];
  headers: { name: ReactNode; balance: ReactNode; created: ReactNode };
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function sendReminders() {
    setPending(true);
    setMessage(null);
    const result = await sendJson<ReminderResult>("POST", "/api/families/reminders", {
      familyIds: [...selected],
    });
    setPending(false);
    if (!result.ok) {
      setMessage({ ok: false, text: result.error });
      return;
    }
    const { enqueued, alreadySent, skipped } = result.data;
    setMessage({
      ok: true,
      text: `Reminders queued: ${enqueued}. Already reminded today: ${alreadySent}. Skipped (nothing owed): ${skipped}.`,
    });
    setSelected(new Set());
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <button
          type="button"
          className={secondaryButton}
          disabled={!hydrated || selected.size === 0 || pending}
          onClick={sendReminders}
        >
          {pending ? "Sending…" : `Send reminder${selected.size ? ` (${selected.size})` : ""}`}
        </button>
        {message ? (
          <p role="status" className={message.ok ? noticeClass : errorClass}>
            {message.text}
          </p>
        ) : null}
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="w-10 px-3 py-2">
                <input
                  type="checkbox"
                  aria-label="Select all families on this page"
                  checked={allSelected}
                  onChange={() =>
                    setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.id)))
                  }
                />
              </th>
              <th className="px-3 py-2">{headers.name}</th>
              <th className="px-3 py-2">Students</th>
              <th className="px-3 py-2">Billing email</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">{headers.created}</th>
              <th className="px-3 py-2 text-right">{headers.balance}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.id}
                className="border-b border-slate-100 last:border-0 hover:bg-slate-50"
              >
                <td className="px-3 py-2">
                  <input
                    type="checkbox"
                    aria-label={`Select ${row.name}`}
                    checked={selected.has(row.id)}
                    onChange={() => toggle(row.id)}
                  />
                </td>
                <td className="px-3 py-2 font-medium">
                  <Link href={`/families/${row.id}`} className="hover:underline">
                    {row.name}
                  </Link>
                </td>
                <td className="px-3 py-2 text-slate-600">{row.studentNames || "—"}</td>
                <td className="px-3 py-2 text-slate-600">{row.billingEmail}</td>
                <td className="px-3 py-2">
                  <span className="flex gap-1">
                    {row.status}
                    {row.hasPastDue ? <Badge tone="bad">past due</Badge> : null}
                  </span>
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-slate-600">{row.added}</td>
                <td
                  className={`px-3 py-2 text-right tabular-nums ${row.owes ? "font-medium text-slate-900" : "text-slate-500"}`}
                >
                  {row.balance}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
