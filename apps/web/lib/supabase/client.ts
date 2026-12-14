"use client";

import { createBrowserClient } from "@supabase/ssr";

/**
 * Browser Supabase client: shares the auth cookies set at sign-in, so Realtime subscriptions run as the signed-in
 * user and RLS decides which rows they receive. Anon key only.
 */
export function createSupabaseBrowserClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key)
    throw new Error("NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are required");
  return createBrowserClient(url, key);
}
