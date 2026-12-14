import { ValidationError } from "@tbs/core";
import { feePlanFields, updateFeePlan } from "@tbs/db";
import { pathId, staffCaller } from "@/lib/api";
import { db } from "@/lib/db";
import { errorResponse, parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const bodySchema = feePlanFields.partial().strict();

/**
 * PATCH /api/fee-plans/{id} — change name, amount (future billing runs only) or active. Auth: admin. 200.
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { userId, staff } = await staffCaller(["admin"]);
    const feePlanId = pathId((await params).id, "Fee plan");
    const body = await parseJsonBody(request, bodySchema);
    if (Object.keys(body).length === 0) throw new ValidationError("Nothing to update");
    await updateFeePlan(db(), { ...body, schoolId: staff.schoolId, feePlanId, actorId: userId });
    return Response.json({ updated: true });
  } catch (error) {
    return errorResponse(error);
  }
}
