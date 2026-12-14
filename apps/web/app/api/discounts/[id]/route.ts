import { ValidationError } from "@tbs/core";
import { discountFields, updateDiscount } from "@tbs/db";
import { pathId, staffCaller } from "@/lib/api";
import { db } from "@/lib/db";
import { errorResponse, parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const bodySchema = discountFields.partial().strict();

/** PATCH /api/discounts/{id} — partial update (validated again as a whole). Auth: admin. 200. */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { userId, staff } = await staffCaller(["admin"]);
    const discountId = pathId((await params).id, "Discount");
    const body = await parseJsonBody(request, bodySchema);
    if (Object.keys(body).length === 0) throw new ValidationError("Nothing to update");
    await updateDiscount(db(), { ...body, schoolId: staff.schoolId, discountId, actorId: userId });
    return Response.json({ updated: true });
  } catch (error) {
    return errorResponse(error);
  }
}
