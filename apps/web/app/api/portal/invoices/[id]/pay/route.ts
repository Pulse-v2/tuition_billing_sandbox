import { chargeInvoiceNow } from "@tbs/db";
import { parentCaller, pathId } from "@/lib/api";
import { db } from "@/lib/db";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";

/**
 * POST /api/portal/invoices/{id}/pay — "Pay now": charge the saved card for an open or past-due invoice of the
 * parent's own family (403 for any other invoice). Auth: parent. 202 { jobId, attemptNo, created }.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { userId, parent } = await parentCaller();
    const result = await chargeInvoiceNow(db(), {
      schoolId: parent.schoolId,
      familyId: parent.familyId,
      invoiceId: pathId((await params).id, "Invoice"),
      actorId: userId,
      source: "portal",
      now: new Date(),
    });
    return Response.json(result, { status: 202 });
  } catch (error) {
    return errorResponse(error);
  }
}
