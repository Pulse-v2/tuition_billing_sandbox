import { UnauthorizedError } from "@tbs/core";
import { enqueue, JOB_TYPES, requireStaff, withTransaction } from "@tbs/db";
import { z } from "zod";
import { getUserId } from "@/lib/auth";
import { db } from "@/lib/db";
import { errorResponse, parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const bodySchema = z.object({
  kind: z.enum(["sleep", "flaky"]),
  schoolId: z.guid().optional(),
});

const DEMO_BATCHES = {
  sleep: { count: 50, type: JOB_TYPES.demoSleep },
  flaky: { count: 20, type: JOB_TYPES.demoFlaky },
} as const;

/** POST /api/monitor/enqueue-demo — staff enqueue a batch of demo jobs for the Monitor (one transaction). */
export async function POST(request: Request): Promise<Response> {
  try {
    const userId = await getUserId();
    if (!userId) throw new UnauthorizedError();
    const body = await parseJsonBody(request, bodySchema);
    const staff = await requireStaff(db(), userId, body.schoolId);
    const batch = DEMO_BATCHES[body.kind];

    const jobIds = await withTransaction(db(), async (tx) => {
      const ids: string[] = [];
      for (let i = 0; i < batch.count; i += 1) {
        const { jobId } = await enqueue(
          tx,
          body.kind === "sleep"
            ? {
                type: batch.type,
                schoolId: staff.schoolId,
                payload: { ms: 300 + Math.floor(Math.random() * 2_700) },
              }
            : {
                type: batch.type,
                schoolId: staff.schoolId,
                payload: { failProbability: 0.6, ms: 200 + Math.floor(Math.random() * 800) },
                maxAttempts: 4,
              },
        );
        ids.push(jobId);
      }
      return ids;
    });
    return Response.json({ enqueued: jobIds.length, jobIds }, { status: 202 });
  } catch (error) {
    return errorResponse(error);
  }
}
