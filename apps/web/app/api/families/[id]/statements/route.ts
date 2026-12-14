import { NotFoundError } from "@tbs/core";
import { requestStatement } from "@tbs/db";
import { z } from "zod";
import { pathId, staffCaller } from "@/lib/api";
import { db } from "@/lib/db";
import { errorResponse, parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const bodySchema = z.object({
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "period must be YYYY-MM"),
});

/**
 * POST /api/families/{id}/statements { period } — generate the family's statement PDF for a month (not a future
 * one). Auth: admin or accountant of the family's school. 202 { jobId, created }: nothing new since the last
 * statement → the same job.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { userId, staff } = await staffCaller();
    const familyId = pathId((await params).id, "Family");
    const body = await parseJsonBody(request, bodySchema);
    const [family] = await db()<{ id: string }[]>`
      select id from public.families where id = ${familyId} and school_id = ${staff.schoolId}
    `;
    if (!family) throw new NotFoundError("Family not found");
    const result = await requestStatement(db(), {
      familyId,
      period: body.period,
      requestedBy: userId,
      now: new Date(),
    });
    return Response.json({ jobId: result.jobId, created: result.created }, { status: 202 });
  } catch (error) {
    return errorResponse(error);
  }
}
