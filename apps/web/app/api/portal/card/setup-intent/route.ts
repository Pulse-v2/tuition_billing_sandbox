import { NotFoundError } from "@tbs/core";
import { createCardSetupIntent } from "@tbs/payments";
import { parentCaller } from "@/lib/api";
import { cardMode, webStripe } from "@/lib/cards";
import { db } from "@/lib/db";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";

/**
 * POST /api/portal/card/setup-intent — start a card update in real Stripe test mode: { clientSecret } for the
 * Payment Element. 404 in fake mode (the portal uses the test-card form instead). Auth: parent.
 */
export async function POST(): Promise<Response> {
  try {
    const { userId, parent } = await parentCaller();
    if (cardMode() !== "stripe") throw new NotFoundError("Stripe card setup is not configured");
    const { clientSecret } = await createCardSetupIntent(db(), webStripe(), {
      familyId: parent.familyId,
      actorId: userId,
    });
    return Response.json({ clientSecret });
  } catch (error) {
    return errorResponse(error);
  }
}
