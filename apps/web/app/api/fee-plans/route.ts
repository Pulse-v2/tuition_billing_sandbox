import { createFeePlan, feePlanFields, listFeePlans } from "@tbs/db";
import { staffCaller } from "@/lib/api";
import { db } from "@/lib/db";
import { errorResponse, parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

/** GET /api/fee-plans — the school's fee plans. Auth: admin or accountant. */
export async function GET(): Promise<Response> {
  try {
    const { staff } = await staffCaller();
    return Response.json({ feePlans: await listFeePlans(db(), staff.schoolId) });
  } catch (error) {
    return errorResponse(error);
  }
}

const bodySchema = feePlanFields.extend({ active: feePlanFields.shape.active.default(true) });

/** POST /api/fee-plans — create a monthly fee plan { name, amountCents, active? }. Auth: admin. 201 { id }. */
export async function POST(request: Request): Promise<Response> {
  try {
    const { userId, staff } = await staffCaller(["admin"]);
    const body = await parseJsonBody(request, bodySchema);
    const result = await createFeePlan(db(), {
      ...body,
      schoolId: staff.schoolId,
      actorId: userId,
    });
    return Response.json(result, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
