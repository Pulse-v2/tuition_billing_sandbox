import { DomainError, testCardFromNumber, ValidationError } from "@tbs/core";
import { confirmCardSetup, setFamilyCard } from "@tbs/payments";
import { z } from "zod";
import { parentCaller } from "@/lib/api";
import { cardMode, webStripe } from "@/lib/cards";
import { db } from "@/lib/db";
import { errorResponse, parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const bodySchema = z.union([
  // Real mode: the SetupIntent the Payment Element just confirmed.
  z.object({ setupIntentId: z.string().regex(/^seti_[A-Za-z0-9]+$/) }).strict(),
  // Fake mode: a Stripe test card number typed into the sandbox form.
  z.object({ cardNumber: z.string().trim().max(30) }).strict(),
]);

class CardUpdateUnavailableError extends DomainError {
  constructor() {
    super("card_update_unavailable", "Card updates are not configured on this server", 503);
  }
}

/**
 * POST /api/portal/card — make a new card the family's default for future charges. Auth: parent (own family only).
 * Real mode: { setupIntentId } (must belong to this family's Stripe customer). Fake mode: { cardNumber } —
 * 4242 4242 4242 4242 succeeds, 4000 0000 0000 0341 is always declined, anything else is a 400.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const { userId, parent } = await parentCaller();
    const body = await parseJsonBody(request, bodySchema);
    const mode = cardMode();

    if (mode === "stripe" && "setupIntentId" in body) {
      await confirmCardSetup(db(), webStripe(), {
        familyId: parent.familyId,
        setupIntentId: body.setupIntentId,
        actorId: userId,
      });
      return Response.json({ updated: true });
    }
    if (mode === "fake" && "cardNumber" in body) {
      const card = testCardFromNumber(body.cardNumber);
      if (!card) {
        throw new ValidationError(
          "Use a Stripe test card: 4242 4242 4242 4242 (or 4000 0000 0000 0341 to decline)",
        );
      }
      await setFamilyCard(db(), null, "fake", { familyId: parent.familyId, card, actorId: userId });
      return Response.json({ updated: true, card });
    }
    if (mode === null) throw new CardUpdateUnavailableError();
    throw new ValidationError(
      mode === "stripe" ? "Expected setupIntentId" : "Expected cardNumber (sandbox test card form)",
    );
  } catch (error) {
    return errorResponse(error);
  }
}
