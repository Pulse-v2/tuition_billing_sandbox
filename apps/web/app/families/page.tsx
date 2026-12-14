import { formatUsd, ValidationError } from "@tbs/core";
import {
  FAMILY_SORTS,
  FAMILY_STATUSES,
  listFamilies,
  type FamilyListPage,
  type FamilySort,
  type SortDir,
} from "@tbs/db";
import Link from "next/link";
import { z } from "zod";
import { AccessDenied } from "@/components/access-denied";
import { inputClass, labelClass, primaryButton } from "@/components/form-styles";
import { FamilyStatus } from "@/components/status";
import { requireStaffPage } from "@/lib/auth";
import { db } from "@/lib/db";
import { StaffHeader } from "../staff-header";
import { FamiliesTable } from "./families-table";

export const metadata = { title: "Families · Tuition Billing Sandbox" };

const PAGE_SIZE = 20;

// Invalid query values fall back to defaults instead of erroring: this is a page, not an API.
const searchSchema = z.object({
  q: z.string().trim().max(100).catch(""),
  status: z.enum(FAMILY_STATUSES).optional().catch(undefined),
  balance: z.literal("positive").optional().catch(undefined),
  pastDue: z.literal("1").optional().catch(undefined),
  sort: z.enum(FAMILY_SORTS).catch("name"),
  dir: z.enum(["asc", "desc"]).catch("asc"),
  cursor: z.string().max(500).optional().catch(undefined),
});
type Search = z.infer<typeof searchSchema>;

function href(search: Search, change: Partial<Search>): string {
  const merged = { ...search, ...change };
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(merged)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  const query = params.toString();
  return query ? `/families?${query}` : "/families";
}

export default async function FamiliesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { staff } = await requireStaffPage("/families");
  if (!staff) {
    return (
      <AccessDenied
        title="Staff only"
        message="Families are available to school admins and accountants."
      />
    );
  }

  const raw = await searchParams;
  const search = searchSchema.parse(
    Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])),
  );

  let page: FamilyListPage;
  let cursorError = false;
  const query = {
    schoolId: staff.schoolId,
    q: search.q || undefined,
    status: search.status,
    balance: search.balance,
    pastDue: search.pastDue ? true : undefined,
    sort: search.sort,
    dir: search.dir,
    limit: PAGE_SIZE,
  };
  try {
    page = await listFamilies(db(), { ...query, cursor: search.cursor });
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    cursorError = true;
    page = await listFamilies(db(), query);
  }

  const sortLink = (sort: FamilySort, label: string) => {
    const active = search.sort === sort;
    const dir: SortDir = active && search.dir === "asc" ? "desc" : "asc";
    return (
      <Link
        href={href(search, { sort, dir, cursor: undefined })}
        className="inline-flex items-center gap-1 hover:text-slate-900"
        aria-label={`Sort by ${label}`}
      >
        {label}
        {active ? <span aria-hidden>{search.dir === "asc" ? "▲" : "▼"}</span> : null}
      </Link>
    );
  };

  return (
    <>
      <StaffHeader schoolName={staff.schoolName} role={staff.role} active="families" wide />
      <main className="mx-auto flex max-w-7xl flex-col gap-5 px-6 py-8">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Families</h1>
            <p className="mt-1 text-sm text-slate-600">
              Search by family name, billing email or student name. Balances come from the ledger.
            </p>
          </div>
        </div>

        <form
          method="get"
          action="/families"
          className="flex flex-wrap items-end gap-3"
          role="search"
        >
          <label className={labelClass}>
            Search
            <input
              name="q"
              type="search"
              defaultValue={search.q}
              placeholder="Name, email or student"
              className={`${inputClass} w-72`}
            />
          </label>
          <label className={labelClass}>
            Status
            <select name="status" defaultValue={search.status ?? ""} className={inputClass}>
              <option value="">Any</option>
              {FAMILY_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 pb-2 text-sm">
            <input
              type="checkbox"
              name="balance"
              value="positive"
              defaultChecked={search.balance === "positive"}
            />
            Balance &gt; 0
          </label>
          <label className="flex items-center gap-2 pb-2 text-sm">
            <input
              type="checkbox"
              name="pastDue"
              value="1"
              defaultChecked={search.pastDue === "1"}
            />
            Past due
          </label>
          <input type="hidden" name="sort" value={search.sort} />
          <input type="hidden" name="dir" value={search.dir} />
          <button type="submit" className={primaryButton}>
            Search
          </button>
          {search.q || search.status || search.balance || search.pastDue ? (
            <Link
              href="/families"
              className="pb-2 text-sm text-slate-600 underline underline-offset-4"
            >
              Clear
            </Link>
          ) : null}
        </form>

        {cursorError ? (
          <p role="status" className="text-sm text-amber-800">
            That page link was for another sort order; showing the first page.
          </p>
        ) : null}

        <FamiliesTable
          rows={page.rows.map((r) => ({
            id: r.id,
            name: r.name,
            billingEmail: r.billingEmail,
            studentNames: r.studentNames,
            balance: formatUsd(r.balanceCents),
            owes: r.balanceCents > 0,
            hasPastDue: r.hasPastDue,
            added: r.createdAt.toLocaleDateString("en-US", {
              timeZone: staff.timezone,
              dateStyle: "medium",
            }),
            status: <FamilyStatus status={r.status} />,
          }))}
          headers={{
            name: sortLink("name", "Family"),
            balance: sortLink("balance", "Balance"),
            created: sortLink("created", "Added"),
          }}
        />

        <nav aria-label="Pagination" className="flex items-center justify-between text-sm">
          <span className="text-slate-500">
            {page.rows.length === 0 ? "No families match." : `Showing ${page.rows.length} families`}
          </span>
          <span className="flex gap-4">
            {page.prevCursor ? (
              <Link
                href={href(search, { cursor: page.prevCursor })}
                className="underline underline-offset-4"
              >
                ← Previous
              </Link>
            ) : (
              <span className="text-slate-400">← Previous</span>
            )}
            {page.nextCursor ? (
              <Link
                href={href(search, { cursor: page.nextCursor })}
                className="underline underline-offset-4"
              >
                Next →
              </Link>
            ) : (
              <span className="text-slate-400">Next →</span>
            )}
          </span>
        </nav>
      </main>
    </>
  );
}
