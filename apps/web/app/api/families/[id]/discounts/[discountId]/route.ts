import { removeDiscount } from "@tbs/db";
import { z } from "zod";
import { parseQuery, pathId, staffCaller } from "@/lib/api";
import { db } from "@/lib/db";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";

const querySchema = z.object({ studentId: z.guid().optional() });

/**
 * DELETE /api/families/{id}/discounts/{discountId}[?studentId=] — remove a family (or student) discount.
 * Auth: admin or accountant. 204; 404 if it was not applied.
 */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string; discountId: string }> },
): Promise<Response> {
  try {
    const { userId, staff } = await staffCaller();
    const { id, discountId } = await params;
    const query = parseQuery(request, querySchema);
    await removeDiscount(db(), {
      schoolId: staff.schoolId,
      familyId: pathId(id, "Family"),
      discountId: pathId(discountId, "Discount"),
      studentId: query.studentId,
      actorId: userId,
    });
    return new Response(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
