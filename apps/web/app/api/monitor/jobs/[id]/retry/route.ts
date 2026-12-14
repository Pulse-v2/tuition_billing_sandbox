import { ConflictError, NotFoundError, UnauthorizedError } from "@tbs/core";
import { recordOpsAction, requireStaff, retryJob, setActor, withTransaction } from "@tbs/db";
import { z } from "zod";
import { getUserId } from "@/lib/auth";
import { db } from "@/lib/db";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";

/**
 * POST /api/monitor/jobs/{id}/retry — staff send a dead-letter job (dead or failed) back to the queue with fresh
 * attempts. The job must belong to the caller's school. The reset and its ops_actions row (audited) commit together.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const userId = await getUserId();
    if (!userId) throw new UnauthorizedError();
    const jobId = z.guid().parse((await params).id);
    const staff = await requireStaff(db(), userId);
    const now = new Date();

    const result = await withTransaction(db(), async (tx) => {
      await setActor(tx, userId);
      const r = await retryJob(tx, { jobId, schoolId: staff.schoolId, now });
      if (r.retried) {
        await recordOpsAction(tx, {
          schoolId: staff.schoolId,
          actorId: userId,
          kind: "ops",
          action: "retry_job",
          targetId: jobId,
          params: { type: r.job.type },
          now,
        });
      }
      return r;
    });
    if (!result.retried) {
      if (result.reason === "not_found") throw new NotFoundError("Job not found");
      throw new ConflictError(
        `Only dead or failed jobs can be retried (this one is ${result.status})`,
      );
    }
    return Response.json({ jobId, status: result.job.status });
  } catch (error) {
    if (error instanceof z.ZodError) return errorResponse(new NotFoundError("Job not found"));
    return errorResponse(error);
  }
}
