import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "../src";

// Runs as the postgres superuser (bypasses RLS) to check the shape of supabase/seed.sql.
// Scoped to the seeded schools and users: other integration tests add fixture schools that cannot be deleted
// (ledger rows are append-only), so "everything in the database" is not the seed.
const SEEDED_SCHOOLS = ["Maple Grove Academy", "Riverside Montessori"];
const SEEDED_EMAIL_DOMAINS = ["%@maple.test", "%@riverside.test"];
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

describe("seed sanity", () => {
  let db: Db;

  beforeAll(() => {
    db = createDb(DATABASE_URL, { max: 2 });
  });

  afterAll(async () => {
    await db.end();
  });

  it("seeds the two schools exactly once", async () => {
    const rows = await db<{ name: string }[]>`
      select name from public.schools where name in ${db(SEEDED_SCHOOLS)} order by name
    `;
    expect(rows.map((r) => r.name)).toEqual(SEEDED_SCHOOLS);
  });

  it("has the expected people, families and pricing per school", async () => {
    const rows = await db<
      {
        name: string;
        admins: number;
        accountants: number;
        families: number;
        families_with_siblings: number;
        fee_plans: number;
        sibling_discounts: number;
        scholarship_links: number;
      }[]
    >`
      select
        s.name,
        (select count(*)::int from public.memberships m where m.school_id = s.id and m.role = 'admin') as admins,
        (select count(*)::int from public.memberships m where m.school_id = s.id and m.role = 'accountant') as accountants,
        (select count(*)::int from public.families f where f.school_id = s.id) as families,
        (select count(*)::int from (
           select family_id from public.students st where st.school_id = s.id
           group by family_id having count(*) >= 2) x) as families_with_siblings,
        (select count(*)::int from public.fee_plans p where p.school_id = s.id and p.active) as fee_plans,
        (select count(*)::int from public.discounts d
           where d.school_id = s.id and d.scope = 'sibling' and d.kind = 'percent' and d.value = 1000) as sibling_discounts,
        (select count(*)::int from public.student_discounts sd
           join public.discounts d on d.id = sd.discount_id
           where sd.school_id = s.id and d.scope = 'scholarship') as scholarship_links
      from public.schools s
      where s.name in ${db(SEEDED_SCHOOLS)}
      order by s.name
    `;

    expect(rows).toHaveLength(2);
    for (const school of rows) {
      expect(school.admins, school.name).toBe(1);
      expect(school.accountants, school.name).toBe(1);
      expect(school.families, school.name).toBeGreaterThanOrEqual(8);
      expect(school.families, school.name).toBeLessThanOrEqual(10);
      expect(school.families_with_siblings, school.name).toBeGreaterThanOrEqual(3);
      expect(school.fee_plans, school.name).toBeGreaterThanOrEqual(1);
      expect(school.sibling_discounts, school.name).toBe(1);
      expect(school.scholarship_links, school.name).toBe(1);
    }
  });

  it("gives every parent membership a family in the same school", async () => {
    const bad = await db`
      select m.id
      from public.memberships m
      left join public.families f on f.id = m.family_id
      where m.role = 'parent' and (m.family_id is null or f.school_id is distinct from m.school_id)
    `; // every parent membership, seeded or not
    expect(bad).toHaveLength(0);

    const counts = await db<{ parents: number }[]>`
      select count(*)::int as parents from public.memberships m
      join public.schools s on s.id = m.school_id
      where m.role = 'parent' and s.name in ${db(SEEDED_SCHOOLS)}
    `;
    expect(counts[0]?.parents).toBe(18);
  });

  it("gives every family exactly one primary guardian", async () => {
    const bad = await db`
      select f.id
      from public.families f
      join public.schools s on s.id = f.school_id and s.name in ${db(SEEDED_SCHOOLS)}
      left join public.guardians g on g.family_id = f.id and g.is_primary
      group by f.id
      having count(g.id) <> 1
    `;
    expect(bad).toHaveLength(0);
  });

  it("enrolls every student in a fee plan of their own school", async () => {
    const bad = await db`
      select st.id
      from public.students st
      where not exists (
        select 1 from public.enrollments e
        join public.fee_plans p on p.id = e.fee_plan_id
        where e.student_id = st.id and p.school_id = st.school_id
      )
    `;
    expect(bad).toHaveLength(0);
  });

  it("gives every seeded auth user a profile, an email identity and a membership", async () => {
    const bad = await db`
      select u.email
      from auth.users u
      where (u.email like ${SEEDED_EMAIL_DOMAINS[0]!} or u.email like ${SEEDED_EMAIL_DOMAINS[1]!})
        and (not exists (select 1 from public.profiles p where p.id = u.id)
         or not exists (select 1 from auth.identities i where i.user_id = u.id and i.provider = 'email')
         or not exists (select 1 from public.memberships m where m.profile_id = u.id))
    `;
    expect(bad).toHaveLength(0);

    const seeded = await db`
      select 1 from auth.users
      where email like ${SEEDED_EMAIL_DOMAINS[0]!} or email like ${SEEDED_EMAIL_DOMAINS[1]!}
    `;
    expect(seeded).toHaveLength(22);
  });
});
