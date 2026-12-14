import { ValidationError } from "./errors";
import { formatUsd, type Cents } from "./money";

export const NOTIFICATION_TEMPLATES = [
  "invoice_issued",
  "payment_succeeded",
  "payment_failed",
  "past_due",
  "balance_reminder",
] as const;
export type NotificationTemplate = (typeof NOTIFICATION_TEMPLATES)[number];
export type NotificationChannel = "email" | "sms";

export interface NotificationData {
  schoolName: string;
  familyName: string;
  /** Invoice total (or balance for reminders). */
  amountCents: Cents;
  period?: string;
  dueDate?: string;
  /** payment_failed: when the card is tried again. */
  retryAt?: Date;
  /** The school's IANA time zone, for dates shown to the family. */
  timeZone: string;
}

export interface RenderedNotification {
  /** Email only. */
  subject: string | null;
  body: string;
}

/** SMS longer than one segment costs double: templates must fit. */
export const SMS_MAX_LENGTH = 160;

function need<K extends keyof NotificationData>(
  data: NotificationData,
  key: K,
  template: NotificationTemplate,
): NonNullable<NotificationData[K]> {
  const value = data[key];
  if (value === undefined || value === null) {
    throw new ValidationError(`template ${template} needs ${String(key)}`);
  }
  return value as NonNullable<NotificationData[K]>;
}

function formatDateTime(date: Date, timeZone: string): string {
  return date.toLocaleString("en-US", { timeZone, dateStyle: "medium", timeStyle: "short" });
}

/**
 * Subject and body of a family notification. Pure: the same data always renders the same text (it is stored on the
 * notification row when it is queued, so a retry sends exactly what was decided at the time of the event).
 */
export function renderNotification(
  template: NotificationTemplate,
  channel: NotificationChannel,
  data: NotificationData,
): RenderedNotification {
  const amount = formatUsd(data.amountCents);
  const sms = channel === "sms";
  let subject: string;
  let body: string;
  let text: string; // SMS

  switch (template) {
    case "invoice_issued": {
      const period = need(data, "period", template);
      const due = need(data, "dueDate", template);
      subject = `${data.schoolName}: tuition invoice for ${period}`;
      body = `Hello ${data.familyName},\n\nYour tuition invoice for ${period} is ready: ${amount}, due ${due}. Your saved card will be charged automatically on the due date.\n\nYou can view and download it in your family portal.\n\n${data.schoolName}`;
      text = `${data.schoolName}: invoice ${period} for ${amount} is due ${due}. It will be charged to your saved card.`;
      break;
    }
    case "payment_succeeded": {
      const period = need(data, "period", template);
      subject = `${data.schoolName}: payment received for ${period}`;
      body = `Hello ${data.familyName},\n\nThank you — we received your payment of ${amount} for ${period}.\n\n${data.schoolName}`;
      text = `${data.schoolName}: payment of ${amount} for ${period} received. Thank you!`;
      break;
    }
    case "payment_failed": {
      const period = need(data, "period", template);
      const retry = formatDateTime(need(data, "retryAt", template), data.timeZone);
      subject = `${data.schoolName}: payment for ${period} did not go through`;
      body = `Hello ${data.familyName},\n\nWe could not charge your card for the ${period} tuition invoice (${amount}). We will try again on ${retry}.\n\nTo avoid another failed payment, please update your card in the family portal.\n\n${data.schoolName}`;
      text = `${data.schoolName}: card payment of ${amount} for ${period} failed. Next try ${retry}. Update your card in the portal.`;
      break;
    }
    case "past_due": {
      const period = need(data, "period", template);
      subject = `${data.schoolName}: invoice ${period} is past due`;
      body = `Hello ${data.familyName},\n\nYour tuition invoice for ${period} (${amount}) is past due: every automatic payment attempt failed.\n\nPlease update your card and use "Pay now" in the family portal.\n\n${data.schoolName}`;
      text = `${data.schoolName}: invoice ${period} (${amount}) is past due. Update your card and use Pay now in the portal.`;
      break;
    }
    case "balance_reminder": {
      subject = `${data.schoolName}: balance reminder`;
      body = `Hello ${data.familyName},\n\nThis is a friendly reminder that your account balance is ${amount}.\n\nYou can see the details and pay in the family portal.\n\n${data.schoolName}`;
      text = `${data.schoolName}: reminder, your balance is ${amount}. Details in the family portal.`;
      break;
    }
    default: {
      const unknown: never = template;
      throw new ValidationError(`unknown notification template ${String(unknown)}`);
    }
  }

  if (!sms) return { subject, body };
  if (text.length > SMS_MAX_LENGTH) {
    throw new ValidationError(`${template} SMS is ${text.length} chars (max ${SMS_MAX_LENGTH})`);
  }
  return { subject: null, body: text };
}
