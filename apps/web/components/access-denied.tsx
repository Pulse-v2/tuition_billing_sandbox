import Link from "next/link";

/** Shown when a signed-in user opens a page for another role (the APIs answer 403 as well). */
export function AccessDenied({ title, message }: { title: string; message: string }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-24">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="mt-2 text-slate-600">{message}</p>
      <p className="mt-6 text-sm">
        <Link href="/" className="underline underline-offset-4">
          Home
        </Link>
      </p>
    </main>
  );
}
