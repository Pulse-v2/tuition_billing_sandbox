import Link from "next/link";
import { signOut } from "./login/actions";

const NAV = [
  { key: "families", href: "/families", label: "Families" },
  { key: "billing", href: "/billing", label: "Billing" },
  { key: "settings", href: "/settings/fee-plans", label: "Fee plans & discounts" },
  { key: "monitor", href: "/monitor", label: "Monitor" },
] as const;

export function StaffHeader({
  schoolName,
  role,
  active,
  wide = false,
}: {
  schoolName: string;
  role: string;
  active?: (typeof NAV)[number]["key"];
  wide?: boolean;
}) {
  return (
    <header className="border-b border-slate-200 bg-white">
      <div
        className={`mx-auto flex ${wide ? "max-w-7xl" : "max-w-3xl"} items-center justify-between gap-6 px-6 py-3 text-sm`}
      >
        <span className="flex items-center gap-6">
          <span>
            <span className="font-semibold">{schoolName}</span>
            <span className="ml-2 rounded bg-slate-100 px-2 py-0.5 text-xs capitalize text-slate-600">
              {role}
            </span>
          </span>
          <nav aria-label="Staff" className="flex gap-4">
            {NAV.map((item) => (
              <Link
                key={item.key}
                href={item.href}
                aria-current={active === item.key ? "page" : undefined}
                className={
                  active === item.key
                    ? "font-medium text-slate-900"
                    : "text-slate-600 hover:text-slate-900"
                }
              >
                {item.label}
              </Link>
            ))}
          </nav>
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
