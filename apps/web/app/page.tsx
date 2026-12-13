import Link from "next/link";

export default function HomePage() {
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 px-6 py-24">
      <h1 className="text-3xl font-semibold tracking-tight">Tuition Billing Sandbox</h1>
      <p className="text-slate-600">
        Families, invoices, recurring card payments and a double-entry ledger — with a live System
        Monitor. Under construction.
      </p>
      <p>
        <Link href="/billing" className="font-medium text-slate-900 underline underline-offset-4">
          Staff: Billing →
        </Link>
      </p>
    </main>
  );
}
