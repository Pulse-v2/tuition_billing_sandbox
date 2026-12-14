import { PermanentJobError, RetryLaterError } from "@tbs/core";
import { deliverToMailbox, getChaosFlag, type Db, type NotificationToSend } from "@tbs/db";

export type Channel = "email" | "sms";

export interface OutgoingMessage {
  notification: NotificationToSend;
  now: Date;
}

/**
 * An email or SMS gateway. `send` must be idempotent per notification (fake: unique mailbox row; Resend:
 * Idempotency-Key header), because a job can run again after a lost lease or a crash between "sent" and "marked".
 * Throw ProviderUnavailableError for "try later" (503 / 429 + Retry-After), PermanentJobError for a bad message.
 */
export interface NotificationProvider {
  readonly name: string;
  readonly channel: Channel;
  send(message: OutgoingMessage): Promise<{ providerMessageId: string }>;
}

/** The provider is down or rate limiting: retry, but not before `retryAfterMs` (honoured over the backoff). */
export class ProviderUnavailableError extends RetryLaterError {
  constructor(provider: string, retryAfterMs: number, detail: string) {
    super(
      retryAfterMs,
      `${provider} unavailable: ${detail} (retry after ${Math.round(retryAfterMs / 1000)}s)`,
    );
    this.name = "ProviderUnavailableError";
  }
}

/** Like a real 503 with `Retry-After: 15`. */
export const FAKE_OUTAGE_RETRY_AFTER_MS = 15_000;

/**
 * Demo email: "delivers" into the mailbox table (/monitor/mailbox). With CHAOS_ENABLED it obeys the school's
 * "Email provider outage" flag by refusing with Retry-After, like a real provider having an incident.
 */
export function fakeEmailProvider(
  db: Db,
  options: { chaosEnabled: boolean },
): NotificationProvider {
  return {
    name: "fake-email",
    channel: "email",
    async send({ notification, now }) {
      if (options.chaosEnabled) {
        const outage = await getChaosFlag(db, {
          schoolId: notification.schoolId,
          key: "email_outage",
          now,
        });
        if (outage)
          throw new ProviderUnavailableError(
            "fake-email",
            FAKE_OUTAGE_RETRY_AFTER_MS,
            "chaos email outage",
          );
      }
      const providerMessageId = `fake-email-${notification.id}`;
      await deliverToMailbox(db, { notification, providerMessageId, now });
      return { providerMessageId };
    },
  };
}

/** Demo SMS: same mailbox, channel `sms`. */
export function fakeSmsProvider(db: Db): NotificationProvider {
  return {
    name: "fake-sms",
    channel: "sms",
    async send({ notification, now }) {
      const providerMessageId = `fake-sms-${notification.id}`;
      await deliverToMailbox(db, { notification, providerMessageId, now });
      return { providerMessageId };
    },
  };
}

function retryAfterMs(header: string | null, fallbackMs: number): number {
  if (!header) return fallbackMs;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0)
    return Math.min(Math.round(seconds * 1000), 3_600_000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? fallbackMs : Math.min(Math.max(date - Date.now(), 0), 3_600_000);
}

/** Real email through Resend (EMAIL_PROVIDER=resend). Not used in CI. */
export function resendEmailProvider(options: {
  apiKey: string;
  from: string;
  fetch?: typeof fetch;
}): NotificationProvider {
  const doFetch = options.fetch ?? fetch;
  return {
    name: "resend",
    channel: "email",
    async send({ notification }) {
      const res = await doFetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          "content-type": "application/json",
          // Resend keeps this for 24 h: a retried send returns the first result instead of sending again.
          "idempotency-key": notification.idempotencyKey,
        },
        body: JSON.stringify({
          from: options.from,
          to: [notification.to],
          subject: notification.subject ?? "",
          text: notification.body,
        }),
      });
      if (res.status === 429 || res.status >= 500) {
        throw new ProviderUnavailableError(
          "resend",
          retryAfterMs(res.headers.get("retry-after"), 30_000),
          `${res.status}`,
        );
      }
      const json = (await res.json().catch(() => ({}))) as { id?: unknown; message?: unknown };
      if (!res.ok)
        throw new PermanentJobError(
          `resend rejected the email: ${res.status} ${String(json.message ?? "")}`,
        );
      if (typeof json.id !== "string") throw new Error("resend: no message id in response");
      return { providerMessageId: json.id };
    },
  };
}
