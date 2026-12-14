import { requestStatement } from "@tbs/db";
import { z } from "zod";
import { parentCaller } from "@/lib/api";
import { db } from "@/lib/db";
import { errorResponse, parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const bodySchema = z.object({
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "period must be YYYY-MM"),
});

/**
 * POST /api/portal/statements { period } — the signed-in parent asks for their own family's statement of a month
 * (not a future one). Auth: parent. 202 { jobId, created }.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const { userId, parent } = await parentCaller();
    const body = await parseJsonBody(request, bodySchema);
    const result = await requestStatement(db(), {
      familyId: parent.familyId,
      period: body.period,
      requestedBy: userId,
      now: new Date(),
    });
    return Response.json({ jobId: result.jobId, created: result.created }, { status: 202 });
  } catch (error) {
    return errorResponse(error);
  }
}
