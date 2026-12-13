import { isPeriod, UnauthorizedError, ValidationError } from "@tbs/core";
import { requireStaff, runBillingForPeriod } from "@tbs/db";
import { z } from "zod";
import { getUserId } from "@/lib/auth";
import { db } from "@/lib/db";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";

const bodySchema = z.object({
  period: z.string().refine(isPeriod, "period must be YYYY-MM"),
  schoolId: z.guid().optional(),
});

/**
 * POST /api/billing/run — create this period's invoices for the caller's school.
 * Auth: signed-in admin or accountant of that school (RLS has no write policies here; this check is the gate).
 */
export async function POST(request: Request): Promise<Response> {
  try {
    // JSON only: a cross-site HTML form cannot send application/json without a CORS preflight.
    if (!request.headers.get("content-type")?.includes("application/json")) {
      throw new ValidationError("Content-Type must be application/json");
    }

    const userId = await getUserId();
    if (!userId) throw new UnauthorizedError();

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
      );
    }

    const staff = await requireStaff(db(), userId, parsed.data.schoolId);
    const summary = await runBillingForPeriod(db(), {
      schoolId: staff.schoolId,
      period: parsed.data.period,
      actorId: userId,
    });
    return Response.json(summary);
  } catch (error) {
    return errorResponse(error);
  }
}
