"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useAutoRefresh } from "@/components/use-auto-refresh";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

/**
 * Re-render the mailbox when a message is delivered or a notification changes (Realtime, RLS-filtered to the
 * school), with a slow poll as a fallback while the channel is not live.
 */
export function LiveRefresh({ schoolId }: { schoolId: string }) {
  const router = useRouter();
  const [status, setStatus] = useState("connecting");

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        router.refresh();
      }, 300);
    };
    const channel = supabase.channel(`mailbox:${schoolId}`);
    for (const table of ["mailbox", "notifications"]) {
      channel.on(
        "postgres_changes",
        { event: "*", schema: "public", table, filter: `school_id=eq.${schoolId}` },
        refresh,
      );
    }
    channel.on("system", {}, (payload: { extension?: string; status?: string }) => {
      if (payload.extension !== "postgres_changes") return;
      setStatus(payload.status === "ok" ? "live" : "error");
      if (payload.status === "ok") refresh(); // catch up on anything sent while joining
    });
    void supabase.realtime.setAuth().then(() => {
      if (!closed) channel.subscribe((s) => s !== "SUBSCRIBED" && setStatus(s.toLowerCase()));
    });
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  }, [schoolId, router]);

  // Fallback while Realtime is not live (one refresh at a time).
  useAutoRefresh(status !== "live", 5_000);

  return (
    <span className="text-xs text-slate-500" data-testid="mailbox-realtime">
      {status === "live" ? "● live" : `○ ${status}`}
    </span>
  );
}
