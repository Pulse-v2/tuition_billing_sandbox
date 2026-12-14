import { getPortalView } from "@tbs/db";
import { parentCaller } from "@/lib/api";
import { db } from "@/lib/db";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";

/** GET /api/portal — the signed-in parent's own family: balance, open invoices, payments, students. Auth: parent. */
export async function GET(): Promise<Response> {
  try {
    const { parent } = await parentCaller();
    return Response.json(await getPortalView(db(), parent.familyId));
  } catch (error) {
    return errorResponse(error);
  }
}
