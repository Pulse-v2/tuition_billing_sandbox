import { changeFeePlan } from "@tbs/db";
import { z } from "zod";
import { pathId, staffCaller } from "@/lib/api";
import { db } from "@/lib/db";
import { errorResponse, parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const bodySchema = z.object({
  studentId: z.guid(),
  feePlanId: z.guid(),
  effectiveOn: z.iso.date(),
});

/**
 * POST /api/families/{id}/enrollments — change a student's fee plan from `effectiveOn` (the running enrollment ends
 * the day before). Auth: admin. 201 { enrollmentId }.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { userId, staff } = await staffCaller(["admin"]);
    const familyId = pathId((await params).id, "Family");
    const body = await parseJsonBody(request, bodySchema);
    const result = await changeFeePlan(db(), {
      ...body,
      schoolId: staff.schoolId,
      familyId,
      actorId: userId,
    });
    return Response.json(result, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
