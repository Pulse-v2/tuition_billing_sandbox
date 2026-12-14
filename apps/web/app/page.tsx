import Link from "next/link";
import { serverEnv } from "@/lib/env";

export const dynamic = "force-dynamic";

export default function HomePage() {
  const demo = serverEnv().DEMO_MODE;
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 px-6 py-24">
      <h1 className="text-3xl font-semibold tracking-tight">Tuition Billing Sandbox</h1>
      <p className="text-slate-600">
        Families, invoices, recurring card payments and a double-entry ledger — with a live System
        Monitor.
      </p>
      {demo ? (
        <Link
          href="/demo"
          className="self-start rounded-md bg-slate-900 px-4 py-2 font-medium text-white"
        >
          Try the demo →
        </Link>
      ) : null}
      <ul className="flex flex-col gap-2">
        <li>
          <Link
            href="/families"
            className="font-medium text-slate-900 underline underline-offset-4"
          >
            Staff: Families →
          </Link>
        </li>
        <li>
          <Link href="/monitor" className="font-medium text-slate-900 underline underline-offset-4">
            Staff: System Monitor →
          </Link>
        </li>
        <li>
          <Link href="/portal" className="font-medium text-slate-900 underline underline-offset-4">
            Parents: My account →
          </Link>
        </li>
      </ul>
    </main>
  );
}
