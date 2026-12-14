import { chargeInvoiceNow } from "@tbs/db";
import { pathId, staffCaller } from "@/lib/api";
import { db } from "@/lib/db";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";

/**
 * POST /api/invoices/{id}/charge — "retry charge now" for an open or past-due invoice of the caller's school.
 * Auth: admin or accountant. 202 { jobId, attemptNo, created }: a charge already pending is moved to run now.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { userId, staff } = await staffCaller();
    const result = await chargeInvoiceNow(db(), {
      schoolId: staff.schoolId,
      invoiceId: pathId((await params).id, "Invoice"),
      actorId: userId,
      source: "staff",
      now: new Date(),
    });
    return Response.json(result, { status: 202 });
  } catch (error) {
    return errorResponse(error);
  }
}
