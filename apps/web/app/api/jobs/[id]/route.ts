import { NotFoundError, UnauthorizedError } from "@tbs/core";
import { getJob, getStaffMemberships } from "@tbs/db";
import { z } from "zod";
import { getUserId } from "@/lib/auth";
import { db } from "@/lib/db";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";

/**
 * GET /api/jobs/{id} — status and result of one job. Staff of the job's school only; any other job (or a missing
 * one) is a 404, so ids from other schools are not confirmed to exist.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const userId = await getUserId();
    if (!userId) throw new UnauthorizedError();

    const id = z.guid().safeParse((await params).id);
    if (!id.success) throw new NotFoundError("Job not found");

    const job = await getJob(db(), id.data);
    const schools = new Set((await getStaffMemberships(db(), userId)).map((m) => m.schoolId));
    if (!job || !job.schoolId || !schools.has(job.schoolId))
      throw new NotFoundError("Job not found");

    return Response.json({
      id: job.id,
      type: job.type,
      status: job.status,
      attempts: job.attempts,
      maxAttempts: job.maxAttempts,
      lastError: job.lastError,
      result: job.result,
      createdAt: job.createdAt,
      finishedAt: job.finishedAt,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
