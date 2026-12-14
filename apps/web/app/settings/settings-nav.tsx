import Link from "next/link";

const TABS = [
  { key: "fee-plans", href: "/settings/fee-plans", label: "Fee plans" },
  { key: "discounts", href: "/settings/discounts", label: "Discounts" },
] as const;

export function SettingsNav({ active }: { active: (typeof TABS)[number]["key"] }) {
  return (
    <nav aria-label="Settings" className="flex gap-4 border-b border-slate-200 text-sm">
      {TABS.map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          aria-current={active === tab.key ? "page" : undefined}
          className={`-mb-px border-b-2 px-1 pb-2 ${
            active === tab.key
              ? "border-slate-900 font-medium"
              : "border-transparent text-slate-600 hover:text-slate-900"
          }`}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
