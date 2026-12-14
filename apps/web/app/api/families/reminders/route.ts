import { enqueueReminders } from "@tbs/db";
import { z } from "zod";
import { staffCaller } from "@/lib/api";
import { db } from "@/lib/db";
import { errorResponse, parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const bodySchema = z.object({ familyIds: z.array(z.guid()).min(1).max(100) });

/**
 * POST /api/families/reminders — bulk "send reminder": one notify.reminder job per selected family that owes money,
 * at most once per family per day. Auth: admin or accountant. 202 { enqueued, alreadySent, skipped }.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const { userId, staff } = await staffCaller();
    const body = await parseJsonBody(request, bodySchema);
    const result = await enqueueReminders(db(), {
      schoolId: staff.schoolId,
      familyIds: body.familyIds,
      actorId: userId,
      now: new Date(),
    });
    return Response.json(result, { status: 202 });
  } catch (error) {
    return errorResponse(error);
  }
}
