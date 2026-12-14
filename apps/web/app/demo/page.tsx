import Link from "next/link";
import { notFound } from "next/navigation";
import { DEMO_ACCOUNTS, type DemoRole } from "@/lib/demo";
import { serverEnv } from "@/lib/env";
import { DemoButtons } from "./demo-buttons";

export const metadata = { title: "Try the demo · Tuition Billing Sandbox" };
export const dynamic = "force-dynamic";

const DEMO_SCRIPT_URL =
  "https://github.com/Pulse-v2/tuition_billing_sandbox/blob/main/docs/demo-script.md";

const ORDER: DemoRole[] = ["accountant", "admin", "parent"];

export default function DemoPage() {
  if (!serverEnv().DEMO_MODE) notFound();
  return (
    <main className="mx-auto flex max-w-lg flex-col gap-6 px-6 py-16">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Try the demo</h1>
        <p className="text-slate-600">
          Pick a role at Maple Grove Academy. No sign-up: these are shared demo users with made-up
          families, test-mode Stripe and a demo mailbox. Nothing real is charged or sent.
        </p>
      </div>
      <DemoButtons
        accounts={ORDER.map((role) => ({
          role,
          title: DEMO_ACCOUNTS[role].title,
          email: DEMO_ACCOUNTS[role].email,
          description: DEMO_ACCOUNTS[role].description,
        }))}
      />
      <p className="text-xs text-slate-500">
        Everyone shares this data, and it is reset to the seed every night at 03:00 UTC. Follow the{" "}
        <a href={DEMO_SCRIPT_URL} className="underline" target="_blank" rel="noreferrer">
          3-minute demo script
        </a>{" "}
        to see the Chaos panel break things and the system recover. Prefer email and password?{" "}
        <Link href="/login" className="underline">
          Sign in
        </Link>
        .
      </p>
    </main>
  );
}
