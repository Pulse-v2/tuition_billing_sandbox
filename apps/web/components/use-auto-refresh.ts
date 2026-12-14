"use client";

import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";

/**
 * While `active`, re-render the server page every `everyMs`, one refresh at a time: the next one is scheduled only
 * after the previous has rendered. A fixed interval would start a new refresh before a slow one (a busy server
 * takes seconds) has landed, superseding it, so the page would never update.
 */
export function useAutoRefresh(active: boolean, everyMs: number): void {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  useEffect(() => {
    if (!active || refreshing) return;
    const timer = setTimeout(() => startTransition(() => router.refresh()), everyMs);
    return () => clearTimeout(timer);
  }, [active, refreshing, everyMs, router]);
}
