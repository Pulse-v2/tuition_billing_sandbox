import { NotFoundError } from "@tbs/core";
import { postAdjustment } from "@tbs/db";
import { z } from "zod";
import { pathId, staffCaller } from "@/lib/api";
import { db } from "@/lib/db";
import { errorResponse, parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const bodySchema = z.object({
  /** credit / write_off lower the balance; debit raises it. */
  kind: z.enum(["credit", "write_off", "debit"]),
  amountCents: z
    .number()
    .refine((n) => Number.isSafeInteger(n) && n > 0, "amountCents must be positive integer cents"),
  reason: z.string().trim().min(3, "a reason of at least 3 characters is required").max(500),
});

/**
 * POST /api/families/{id}/adjustments — manual credit, write-off or extra charge, with a required reason. The
 * adjustment, its journal entry and its audit row commit together. Auth: admin or accountant. 201.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { userId, staff } = await staffCaller();
    const familyId = pathId((await params).id, "Family");
    const body = await parseJsonBody(request, bodySchema);

    const [family] = await db()`
      select id from public.families where id = ${familyId} and school_id = ${staff.schoolId}
    `;
    if (!family) throw new NotFoundError("Family not found");

    const label =
      body.kind === "write_off" ? "Write-off" : body.kind === "credit" ? "Credit" : "Charge";
    const result = await postAdjustment(db(), {
      familyId,
      amountCents: body.kind === "debit" ? body.amountCents : -body.amountCents,
      reason: `${label}: ${body.reason}`,
      actorId: userId,
    });
    return Response.json(result, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
