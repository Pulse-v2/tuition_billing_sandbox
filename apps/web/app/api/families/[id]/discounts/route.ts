import { applyDiscount } from "@tbs/db";
import { z } from "zod";
import { pathId, staffCaller } from "@/lib/api";
import { db } from "@/lib/db";
import { errorResponse, parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const bodySchema = z.object({ discountId: z.guid(), studentId: z.guid().optional() });

/**
 * POST /api/families/{id}/discounts — apply a discount to the family, or to one of its students when `studentId`
 * is given. Auth: admin or accountant. 201; 409 if already applied.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { userId, staff } = await staffCaller();
    const familyId = pathId((await params).id, "Family");
    const body = await parseJsonBody(request, bodySchema);
    await applyDiscount(db(), { ...body, schoolId: staff.schoolId, familyId, actorId: userId });
    return Response.json({ applied: true }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
