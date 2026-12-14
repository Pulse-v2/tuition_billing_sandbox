import Link from "next/link";
import { serverEnv } from "@/lib/env";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in · Tuition Billing Sandbox" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;
  return (
    <main className="mx-auto flex max-w-sm flex-col gap-6 px-6 py-24">
      <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
      {serverEnv().DEMO_MODE ? (
        <p className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm">
          Just looking?{" "}
          <Link href="/demo" className="font-medium underline">
            Try the demo
          </Link>{" "}
          with one click.
        </p>
      ) : null}
      <LoginForm next={next} />
      <p className="text-xs text-slate-500">
        Local demo users (password <code>Password123!</code>): staff{" "}
        <code>accountant@maple.test</code>, <code>admin@maple.test</code>; parent{" "}
        <code>parent1@maple.test</code> (see README).
      </p>
    </main>
  );
}
