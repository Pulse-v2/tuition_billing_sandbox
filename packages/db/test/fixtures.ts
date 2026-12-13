import { randomUUID } from "node:crypto";
import { createDb, type Db } from "../src";

export const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

export function testDb(max = 10): Db {
  return createDb(DATABASE_URL, { max });
}

export const PLAN_A_CENTS = 125_000;
export const PLAN_B_CENTS = 145_000;

export interface FamilySpec {
  /** One entry per child: which fee plan they are enrolled in. */
  children: ("A" | "B")[];
}

export interface SchoolFixture {
  schoolId: string;
  staffId: string;
  familyIds: string[];
}

/**
 * A fresh school with its own families, plans and a 10% sibling discount (linked to families with 2+ children).
 * Ledger rows cannot be deleted, so every test builds a new random school instead of cleaning up.
 */
export async function createSchool(db: Db, families: FamilySpec[]): Promise<SchoolFixture> {
  const tag = randomUUID().slice(0, 8);
  const schoolId = randomUUID();
  const staffId = randomUUID();

  await db.begin(async (tx) => {
    await tx`insert into public.schools (id, name) values (${schoolId}, ${"Test School " + tag})`;

    // Staff user (profile is created by the auth.users trigger).
    await tx`
      insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data)
      values ('00000000-0000-0000-0000-000000000000', ${staffId}, 'authenticated', 'authenticated',
              ${`accountant-${tag}@fixture.test`}, '{"full_name": "Fixture Accountant"}')
    `;
    await tx`insert into public.memberships (profile_id, school_id, role) values (${staffId}, ${schoolId}, 'accountant')`;

    const planA = randomUUID();
    const planB = randomUUID();
    await tx`
      insert into public.fee_plans (id, school_id, name, amount_cents) values
        (${planA}, ${schoolId}, 'Plan A', ${PLAN_A_CENTS}),
        (${planB}, ${schoolId}, 'Plan B', ${PLAN_B_CENTS})
    `;
    const sibling = randomUUID();
    await tx`
      insert into public.discounts (id, school_id, name, kind, value, scope, rule)
      values (${sibling}, ${schoolId}, 'Sibling discount', 'percent', 1000, 'sibling', '{"applies_from_child": 2}')
    `;

    for (const [index, spec] of families.entries()) {
      const familyId = randomUUID();
      await tx`
        insert into public.families (id, school_id, name, billing_email)
        values (${familyId}, ${schoolId}, ${`Family ${index + 1}`}, ${`family${index + 1}-${tag}@fixture.test`})
      `;
      for (const [childIndex, plan] of spec.children.entries()) {
        const studentId = randomUUID();
        await tx`
          insert into public.students (id, family_id, school_id, first_name, last_name, grade)
          values (${studentId}, ${familyId}, ${schoolId}, ${`Child${childIndex + 1}`}, ${`F${index + 1}`}, '3')
        `;
        await tx`
          insert into public.enrollments (school_id, student_id, fee_plan_id, starts_on)
          values (${schoolId}, ${studentId}, ${plan === "A" ? planA : planB}, '2026-01-01')
        `;
      }
      if (spec.children.length >= 2) {
        await tx`
          insert into public.family_discounts (school_id, family_id, discount_id)
          values (${schoolId}, ${familyId}, ${sibling})
        `;
      }
    }
  });

  const familyIds = (
    await db<
      { id: string }[]
    >`select id from public.families where school_id = ${schoolId} order by name`
  ).map((r) => r.id);

  return { schoolId, staffId, familyIds };
}

export async function familyBalance(db: Db, familyId: string): Promise<number> {
  const rows = await db<{ balance_cents: string }[]>`
    select balance_cents from public.family_balances where family_id = ${familyId}
  `;
  return Number(rows[0]?.balance_cents ?? 0);
}

export async function ledgerHealth(db: Db, schoolId: string | null) {
  const rows = await db<
    { total_cents: string; imbalanced_entries: number; entries_without_lines: number }[]
  >`
    select total_cents, imbalanced_entries, entries_without_lines
    from public.ledger_health where school_id is not distinct from ${schoolId}::uuid
  `;
  const row = rows[0];
  return {
    totalCents: Number(row?.total_cents ?? 0),
    imbalancedEntries: row?.imbalanced_entries ?? 0,
    entriesWithoutLines: row?.entries_without_lines ?? 0,
  };
}
