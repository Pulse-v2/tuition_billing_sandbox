"use server";

import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from "@/lib/demo";
import { serverEnv } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export interface DemoSignInState {
  error: string | null;
}

const roleSchema = z.enum(["admin", "accountant", "parent"]);

/** One-click sign-in as a seeded demo user. Exists only with DEMO_MODE=true. */
export async function signInAsDemo(
  _prev: DemoSignInState,
  formData: FormData,
): Promise<DemoSignInState> {
  if (!serverEnv().DEMO_MODE) notFound();
  const role = roleSchema.safeParse(formData.get("role"));
  if (!role.success) return { error: "Unknown demo role" };
  const account = DEMO_ACCOUNTS[role.data];

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithPassword({
    email: account.email,
    password: DEMO_PASSWORD,
  });
  if (error) {
    return { error: "The demo sign-in failed. The data may be resetting: try again in a minute." };
  }
  redirect(account.home);
}
