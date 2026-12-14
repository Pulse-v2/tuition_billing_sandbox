import { isPeriod, UnauthorizedError } from "@tbs/core";
import { enqueue, JOB_TYPES, requireStaff, withTransaction } from "@tbs/db";
import { z } from "zod";
import { getUserId } from "@/lib/auth";
import { db } from "@/lib/db";
import { errorResponse, parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const bodySchema = z.object({
  period: z.string().refine(isPeriod, "period must be YYYY-MM"),
  schoolId: z.guid().optional(),
});

/**
 * POST /api/billing/run — queue a billing run for the caller's school. Responds 202 { jobId }; the worker creates
 * the invoices and stores the summary as the job result (poll GET /api/jobs/{jobId}).
 * Auth: signed-in admin or accountant of that school (RLS has no write policies on jobs; this check is the gate).
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const userId = await getUserId();
    if (!userId) throw new UnauthorizedError();
    const body = await parseJsonBody(request, bodySchema);

    const staff = await requireStaff(db(), userId, body.schoolId);
    // No idempotency key: billing itself is idempotent, so a repeated click only re-checks the families.
    const { jobId } = await withTransaction(db(), (tx) =>
      enqueue(tx, {
        type: JOB_TYPES.billingRun,
        schoolId: staff.schoolId,
        payload: { schoolId: staff.schoolId, period: body.period, actorId: userId },
        priority: 10,
      }),
    );
    return Response.json({ jobId }, { status: 202 });
  } catch (error) {
    return errorResponse(error);
  }
}
