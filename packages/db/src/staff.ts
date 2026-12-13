import { ForbiddenError } from "@tbs/core";
import type { Db } from "./client";

export type StaffRole = "admin" | "accountant";

export interface StaffMembership {
  schoolId: string;
  schoolName: string;
  timezone: string;
  role: StaffRole;
}

/** Schools where the profile is admin or accountant. */
export async function getStaffMemberships(db: Db, profileId: string): Promise<StaffMembership[]> {
  const rows = await db<{ school_id: string; name: string; timezone: string; role: StaffRole }[]>`
    select m.school_id, s.name, s.timezone, m.role
    from public.memberships m
    join public.schools s on s.id = m.school_id
    where m.profile_id = ${profileId} and m.role in ('admin', 'accountant')
    order by s.name
  `;
  return rows.map((r) => ({
    schoolId: r.school_id,
    schoolName: r.name,
    timezone: r.timezone,
    role: r.role,
  }));
}

/**
 * The caller's staff membership for `schoolId`, or for their only staff school when `schoolId` is omitted.
 * Throws ForbiddenError otherwise. Route handlers call this before any write (CLAUDE.md rule 5).
 */
export async function requireStaff(
  db: Db,
  profileId: string,
  schoolId?: string,
  roles: readonly StaffRole[] = ["admin", "accountant"],
): Promise<StaffMembership> {
  const memberships = (await getStaffMemberships(db, profileId)).filter((m) =>
    roles.includes(m.role),
  );
  const match = schoolId
    ? memberships.find((m) => m.schoolId === schoolId)
    : memberships.length === 1
      ? memberships[0]
      : undefined;
  if (!match) {
    throw new ForbiddenError(
      schoolId || memberships.length === 0
        ? "Staff access required for this school"
        : "Specify schoolId",
    );
  }
  return match;
}
