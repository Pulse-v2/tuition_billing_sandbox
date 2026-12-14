import "server-only";
import { NotFoundError, UnauthorizedError, ValidationError } from "@tbs/core";
import {
  requireParent,
  requireStaff,
  type ParentMembership,
  type StaffMembership,
  type StaffRole,
} from "@tbs/db";
import { z } from "zod";
import { getUserId } from "./auth";
import { db } from "./db";

/**
 * Route-handler gate for staff APIs (CLAUDE.md rule 5, first of two checks): signed in (401) and staff with one of
 * `roles` in their school (403). Returns the caller's id and membership; all ids in the request are then checked
 * against `staff.schoolId` by the packages/db functions.
 */
export async function staffCaller(
  roles: readonly StaffRole[] = ["admin", "accountant"],
): Promise<{ userId: string; staff: StaffMembership }> {
  const userId = await getUserId();
  if (!userId) throw new UnauthorizedError();
  return { userId, staff: await requireStaff(db(), userId, undefined, roles) };
}

/** Route-handler gate for the parent portal: signed in (401) and parent of a family (403). */
export async function parentCaller(): Promise<{ userId: string; parent: ParentMembership }> {
  const userId = await getUserId();
  if (!userId) throw new UnauthorizedError();
  return { userId, parent: await requireParent(db(), userId) };
}

/** A path id: a malformed one is a 404 like a missing one. */
export function pathId(value: string, what: string): string {
  const parsed = z.guid().safeParse(value);
  if (!parsed.success) throw new NotFoundError(`${what} not found`);
  return parsed.data;
}

/** Validate URL query parameters with `schema` (strings in, coerced by the schema). */
export function parseQuery<S extends z.ZodType>(request: Request, schema: S): z.infer<S> {
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const parsed = schema.safeParse(params);
  if (!parsed.success) {
    throw new ValidationError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "query"}: ${i.message}`).join("; "),
    );
  }
  return parsed.data;
}
