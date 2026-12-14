import { chaosSetCardPayload, type JsonValue } from "@tbs/db";
import { setFamilyCard, type Stripe, type StripeMode } from "@tbs/payments";
import { defineHandler, type RegisteredHandler } from "./types";

/** chaos.set_card — switch a family's saved card to the declining test card or back (Chaos panel). */
export function chaosSetCardHandler(stripe: Stripe, mode: StripeMode): RegisteredHandler {
  return defineHandler(chaosSetCardPayload, async (payload, ctx) => {
    const result = await setFamilyCard(ctx.db, stripe, mode, payload);
    ctx.log.warn({ family_id: payload.familyId, card: payload.card }, "⚡ chaos: family card set");
    return result as unknown as JsonValue;
  });
}
