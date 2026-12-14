import { PermanentJobError } from "@tbs/core";
import {
  getNotification,
  invoiceNotificationData,
  markNotificationAttemptFailed,
  markNotificationSent,
  notifyPastDuePayload,
  notifyReminderPayload,
  notifySendPayload,
  queueNotification,
  toCents,
  withTransaction,
} from "@tbs/db";
import type { Channel, NotificationProvider } from "../notifications/providers";
import { defineHandler, type RegisteredHandler } from "./types";

export type NotificationProviders = Partial<Record<Channel, NotificationProvider>>;

/**
 * notify.send — deliver one queued notification. Already sent → no-op. A provider error is recorded on the row
 * (attempts, last_error, `retrying`) and rethrown, so the queue retries it; a ProviderUnavailableError carries
 * Retry-After, which the worker uses as the minimum delay. After the last attempt the row is `failed` and the job
 * goes to the dead-letter list.
 */
export function notifySendHandler(providers: NotificationProviders): RegisteredHandler {
  return defineHandler(notifySendPayload, async (payload, ctx) => {
    const notification = await getNotification(ctx.db, payload.notificationId);
    if (!notification)
      throw new PermanentJobError(`notification ${payload.notificationId} not found`);
    if (notification.status === "sent") return { skipped: "already_sent" };

    const provider = providers[notification.channel];
    if (!provider) throw new PermanentJobError(`no ${notification.channel} provider configured`);

    const now = ctx.now();
    try {
      const { providerMessageId } = await provider.send({ notification, now });
      await markNotificationSent(ctx.db, {
        id: notification.id,
        provider: provider.name,
        providerMessageId,
        now,
      });
      ctx.log.info(
        {
          notification_id: notification.id,
          family_id: notification.familyId,
          channel: notification.channel,
        },
        "notification sent",
      );
      return { sent: true, provider: provider.name, providerMessageId };
    } catch (error) {
      const final = error instanceof PermanentJobError || ctx.job.attempts >= ctx.job.maxAttempts;
      await markNotificationAttemptFailed(ctx.db, {
        id: notification.id,
        provider: provider.name,
        error: error instanceof Error ? error.message : String(error),
        final,
        now,
      });
      throw error;
    }
  });
}

/** notify.past_due — every charge attempt failed: email + SMS asking the family to update the card and pay. */
export const notifyPastDueHandler = defineHandler(notifyPastDuePayload, async (payload, ctx) => {
  return withTransaction(ctx.db, async (tx) => {
    const invoice = await invoiceNotificationData(tx, payload.invoiceId);
    if (invoice.status !== "past_due") return { skipped: `invoice is ${invoice.status}` };
    const result = await queueNotification(tx, {
      familyId: invoice.familyId,
      invoiceId: payload.invoiceId,
      template: "past_due",
      channels: ["email", "sms"],
      data: { amountCents: invoice.amountCents, period: invoice.period },
      eventKey: payload.invoiceId,
      now: ctx.now(),
    });
    ctx.log.info(
      { family_id: invoice.familyId, queued: result.queued.length },
      "past-due notifications queued",
    );
    return { queued: result.queued.length, skipped: result.skipped };
  });
});

/** notify.reminder — staff "send reminder": email the family its open balance (nothing when it owes nothing). */
export const notifyReminderHandler = defineHandler(notifyReminderPayload, async (payload, ctx) => {
  return withTransaction(ctx.db, async (tx) => {
    const [row] = await tx<{ balance_cents: string }[]>`
      select coalesce((select balance_cents from public.family_balances where family_id = ${payload.familyId}), 0)
        as balance_cents
    `;
    const balance = toCents(row?.balance_cents ?? "0", "balance");
    if (balance <= 0) return { skipped: "no balance due" };
    const result = await queueNotification(tx, {
      familyId: payload.familyId,
      invoiceId: null,
      template: "balance_reminder",
      channels: ["email"],
      data: { amountCents: balance },
      eventKey: `${payload.familyId}:${ctx.job.id}`,
      now: ctx.now(),
    });
    ctx.log.info(
      { family_id: payload.familyId, queued: result.queued.length },
      "balance reminder queued",
    );
    return { queued: result.queued.length };
  });
});
