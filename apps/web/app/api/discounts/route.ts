import { createDiscount, discountFields, listDiscounts } from "@tbs/db";
import { staffCaller } from "@/lib/api";
import { db } from "@/lib/db";
import { errorResponse, parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

/** GET /api/discounts — the school's discount definitions. Auth: admin or accountant. */
export async function GET(): Promise<Response> {
  try {
    const { staff } = await staffCaller();
    return Response.json({ discounts: await listDiscounts(db(), staff.schoolId) });
  } catch (error) {
    return errorResponse(error);
  }
}

const bodySchema = discountFields.extend({
  appliesFromChild: discountFields.shape.appliesFromChild.default(null),
  active: discountFields.shape.active.default(true),
});

/**
 * POST /api/discounts — create a discount { name, kind: percent|fixed, value (basis points | cents), scope,
 * appliesFromChild? }. Auth: admin. 201 { id }.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const { userId, staff } = await staffCaller(["admin"]);
    const body = await parseJsonBody(request, bodySchema);
    const result = await createDiscount(db(), {
      ...body,
      schoolId: staff.schoolId,
      actorId: userId,
    });
    return Response.json(result, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
