import "server-only";
import { getStaffMemberships, type StaffMembership } from "@tbs/db";
import { redirect } from "next/navigation";
import { db } from "./db";
import { createSupabaseServerClient } from "./supabase/server";

/** The signed-in user's id (JWT `sub`, verified by Supabase Auth), or null. */
export async function getUserId(): Promise<string | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims?.sub) return null;
  return data.claims.sub;
}

/** For staff pages: redirect to /login when signed out; null membership when signed in but not staff. */
export async function requireStaffPage(
  nextPath: string,
): Promise<{ userId: string; staff: StaffMembership | null }> {
  const userId = await getUserId();
  if (!userId) redirect(`/login?next=${encodeURIComponent(nextPath)}`);
  const memberships = await getStaffMemberships(db(), userId);
  return { userId, staff: memberships[0] ?? null };
}
