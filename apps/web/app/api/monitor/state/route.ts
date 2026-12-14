import { UnauthorizedError } from "@tbs/core";
import { requireStaff } from "@tbs/db";
import { z } from "zod";
import { getUserId } from "@/lib/auth";
import { db } from "@/lib/db";
import { errorResponse } from "@/lib/http";
import { loadMonitorState } from "@/app/monitor/load-state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/monitor/state — the Monitor's snapshot. The page refetches it once Realtime is subscribed, to pick up
 * changes made between the server render and the subscription. Staff of the school only.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const userId = await getUserId();
    if (!userId) throw new UnauthorizedError();
    const schoolId = z
      .guid()
      .optional()
      .parse(new URL(request.url).searchParams.get("schoolId") ?? undefined);
    const staff = await requireStaff(db(), userId, schoolId);
    return Response.json(await loadMonitorState(staff.schoolId), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
