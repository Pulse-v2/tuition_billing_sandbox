import { signOut } from "./login/actions";

export function StaffHeader({ schoolName, role }: { schoolName: string; role: string }) {
  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-3xl items-center justify-between px-6 py-3 text-sm">
        <span>
          <span className="font-semibold">{schoolName}</span>
          <span className="ml-2 rounded bg-slate-100 px-2 py-0.5 text-xs capitalize text-slate-600">
            {role}
          </span>
        </span>
        <form action={signOut}>
          <button type="submit" className="text-slate-600 hover:text-slate-900">
            Sign out
          </button>
        </form>
      </div>
    </header>
  );
}
