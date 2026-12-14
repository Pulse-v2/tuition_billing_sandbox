"use client";

import { useActionState } from "react";
import { signInAsDemo, type DemoSignInState } from "./actions";

export interface DemoButton {
  role: "admin" | "accountant" | "parent";
  title: string;
  email: string;
  description: string;
}

export function DemoButtons({ accounts }: { accounts: DemoButton[] }) {
  const [state, action, pending] = useActionState<DemoSignInState, FormData>(signInAsDemo, {
    error: null,
  });

  return (
    <div className="flex flex-col gap-3">
      {accounts.map((account) => (
        <form key={account.role} action={action}>
          <input type="hidden" name="role" value={account.role} />
          <button
            type="submit"
            disabled={pending}
            className="flex w-full flex-col items-start gap-1 rounded-lg border border-slate-300 bg-white px-4 py-3 text-left hover:border-slate-900 disabled:opacity-60"
          >
            <span className="font-medium">Sign in as {account.title}</span>
            <span className="text-sm text-slate-600">{account.description}</span>
            <span className="text-xs text-slate-500">{account.email}</span>
          </button>
        </form>
      ))}
      {state.error ? (
        <p role="alert" className="text-sm text-red-700">
          {state.error}
        </p>
      ) : null}
    </div>
  );
}
