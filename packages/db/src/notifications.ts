import {
  NotFoundError,
  renderNotification,
  type NotificationChannel,
  type NotificationData,
  type NotificationTemplate,
} from "@tbs/core";
import type { Db, Tx } from "./client";
import { BACKGROUND_PRIORITY, JOB_TYPES, NOTIFY_SEND_MAX_ATTEMPTS, notifySendKey } from "./jobs";
import { enqueue } from "./queue";
import { toCents } from "./util";

export type NotificationStatus = "pending" | "retrying" | "sent" | "failed";

export interface QueueNotificationInput {
  familyId: string;
  invoiceId: string | null;
  template: NotificationTemplate;
  channels: readonly NotificationChannel[];
  /** What the template prints, besides the school and family (loaded here). */
  data: Omit<NotificationData, "schoolName" | "familyName" | "timeZone">;
  /**
   * Identifies the event, e.g. `{invoiceId}:{attempt}`. The notification key is
   * `notify:{template}:{eventKey}:{channel}`: the same event can never queue the same message twice.
   */
  eventKey: string;
  now?: Date;
}

export interface QueueNotificationResult {
  /** Notifications inserted by this call (0 when the event was already handled). */
  queued: { id: string; channel: NotificationChannel }[];
  /** Channels with no address (no SMS phone on file). */
  skipped: NotificationChannel[];
}

export function notificationKey(
  template: NotificationTemplate,
  eventKey: string,
  channel: NotificationChannel,
): string {
  return `notify:${template}:${eventKey}:${channel}`;
}

/**
 * Transactional outbox for family messages. Call inside the transaction of the event that caused them (billing,
 * payment webhook, dunning): the rendered message and its `notify.send` job commit with the event, or not at all.
 * Recipients: email → families.billing_email; SMS → the primary guardian's phone.
 * Idempotent: `on conflict (idempotency_key) do nothing`, and the send job is enqueued only for a new row.
 */
export async function queueNotification(
  tx: Tx,
  input: QueueNotificationInput,
): Promise<QueueNotificationResult> {
  const [family] = await tx<
    {
      school_id: string;
      school_name: string;
      timezone: string;
      family_name: string;
      billing_email: string;
      phone: string | null;
    }[]
  >`
    select f.school_id, s.name as school_name, s.timezone, f.name as family_name, f.billing_email,
           (select g.phone from public.guardians g
            where g.family_id = f.id and g.is_primary and g.phone is not null and length(trim(g.phone)) > 0
            order by g.created_at, g.id limit 1) as phone
    from public.families f join public.schools s on s.id = f.school_id
    where f.id = ${input.familyId}
  `;
  if (!family) throw new NotFoundError(`family ${input.familyId} not found`);

  const data: NotificationData = {
    ...input.data,
    schoolName: family.school_name,
    familyName: family.family_name,
    timeZone: family.timezone,
  };
  const result: QueueNotificationResult = { queued: [], skipped: [] };

  for (const channel of input.channels) {
    const to = channel === "email" ? family.billing_email.trim() : family.phone?.trim();
    if (!to) {
      result.skipped.push(channel);
      continue;
    }
    const rendered = renderNotification(input.template, channel, data);
    const [row] = await tx<{ id: string }[]>`
      insert into public.notifications
        (school_id, family_id, invoice_id, channel, template, to_address, subject, body, idempotency_key)
      values (
        ${family.school_id}, ${input.familyId}, ${input.invoiceId}, ${channel}, ${input.template}, ${to},
        ${rendered.subject}, ${rendered.body}, ${notificationKey(input.template, input.eventKey, channel)}
      )
      on conflict (idempotency_key) do nothing
      returning id
    `;
    if (!row) continue; // already queued by an earlier delivery of the same event
    await enqueue(tx, {
      type: JOB_TYPES.notifySend,
      schoolId: family.school_id,
      payload: { notificationId: row.id },
      idempotencyKey: notifySendKey(row.id),
      maxAttempts: NOTIFY_SEND_MAX_ATTEMPTS,
      priority: BACKGROUND_PRIORITY,
      ...(input.now ? { now: input.now } : {}),
    });
    result.queued.push({ id: row.id, channel });
  }
  return result;
}

/** Invoice facts the invoice/payment templates print. */
export async function invoiceNotificationData(
  tx: Tx | Db,
  invoiceId: string,
): Promise<{
  familyId: string;
  period: string;
  dueDate: string;
  amountCents: number;
  status: string;
}> {
  const [row] = await tx<
    { family_id: string; period: string; due_date: string; total_cents: string; status: string }[]
  >`
    select family_id, period, due_date::text as due_date, total_cents, status
    from public.invoices where id = ${invoiceId}
  `;
  if (!row) throw new NotFoundError(`invoice ${invoiceId} not found`);
  return {
    familyId: row.family_id,
    period: row.period,
    dueDate: row.due_date,
    amountCents: toCents(row.total_cents, "invoice total"),
    status: row.status,
  };
}

// ---------------------------------------------------------------------------------------------------------
// Delivery (notify.send).
// ---------------------------------------------------------------------------------------------------------

export interface NotificationToSend {
  id: string;
  schoolId: string;
  familyId: string;
  channel: NotificationChannel;
  template: NotificationTemplate;
  to: string;
  subject: string | null;
  body: string;
  status: NotificationStatus;
  attempts: number;
  idempotencyKey: string;
}

export async function getNotification(db: Db | Tx, id: string): Promise<NotificationToSend | null> {
  const [row] = await db<
    {
      id: string;
      school_id: string;
      family_id: string;
      channel: NotificationChannel;
      template: NotificationTemplate;
      to_address: string;
      subject: string | null;
      body: string;
      status: NotificationStatus;
      attempts: number;
      idempotency_key: string;
    }[]
  >`
    select id, school_id, family_id, channel, template, to_address, subject, body, status, attempts, idempotency_key
    from public.notifications where id = ${id}
  `;
  if (!row) return null;
  return {
    id: row.id,
    schoolId: row.school_id,
    familyId: row.family_id,
    channel: row.channel,
    template: row.template,
    to: row.to_address,
    subject: row.subject,
    body: row.body,
    status: row.status,
    attempts: row.attempts,
    idempotencyKey: row.idempotency_key,
  };
}

/** The provider accepted it. Only the first success counts (a re-run after a lost lease changes nothing). */
export async function markNotificationSent(
  db: Db | Tx,
  input: { id: string; provider: string; providerMessageId: string; now: Date },
): Promise<boolean> {
  const rows = await db`
    update public.notifications
    set status = 'sent', provider = ${input.provider}, provider_message_id = ${input.providerMessageId},
        attempts = attempts + 1, last_error = null, sent_at = ${input.now}, updated_at = ${input.now}
    where id = ${input.id} and status <> 'sent'
    returning id
  `;
  return rows.length === 1;
}

/** A delivery attempt failed: `retrying` while the job has attempts left, `failed` after the last one. */
export async function markNotificationAttemptFailed(
  db: Db | Tx,
  input: { id: string; provider: string; error: string; final: boolean; now: Date },
): Promise<void> {
  await db`
    update public.notifications
    set status = ${input.final ? "failed" : "retrying"}, provider = ${input.provider}, attempts = attempts + 1,
        last_error = ${input.error.slice(0, 1000)}, updated_at = ${input.now}
    where id = ${input.id} and status <> 'sent'
  `;
}

/**
 * Fake providers' delivery: one mailbox row per notification. `on conflict do nothing` makes a retried send (crash
 * after delivering, before marking sent) deliver once.
 */
export async function deliverToMailbox(
  db: Db | Tx,
  input: { notification: NotificationToSend; providerMessageId: string; now: Date },
): Promise<{ delivered: boolean }> {
  const n = input.notification;
  const rows = await db`
    insert into public.mailbox (school_id, notification_id, channel, to_address, subject, body, provider_message_id,
                                created_at)
    values (${n.schoolId}, ${n.id}, ${n.channel}, ${n.to}, ${n.subject}, ${n.body}, ${input.providerMessageId},
            ${input.now})
    on conflict (notification_id) do nothing
    returning id
  `;
  return { delivered: rows.length === 1 };
}

// ---------------------------------------------------------------------------------------------------------
// /monitor/mailbox.
// ---------------------------------------------------------------------------------------------------------

export interface MailboxMessage {
  id: string;
  notificationId: string;
  channel: NotificationChannel;
  template: NotificationTemplate;
  to: string;
  subject: string | null;
  body: string;
  familyId: string;
  familyName: string;
  providerMessageId: string;
  createdAt: Date;
}

export async function listMailbox(
  db: Db,
  input: { schoolId: string; limit?: number },
): Promise<MailboxMessage[]> {
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);
  const rows = await db<
    {
      id: string;
      notification_id: string;
      channel: NotificationChannel;
      template: NotificationTemplate;
      to_address: string;
      subject: string | null;
      body: string;
      family_id: string;
      family_name: string;
      provider_message_id: string;
      created_at: Date;
    }[]
  >`
    select m.id, m.notification_id, m.channel, n.template, m.to_address, m.subject, m.body, n.family_id,
           f.name as family_name, m.provider_message_id, m.created_at
    from public.mailbox m
    join public.notifications n on n.id = m.notification_id
    join public.families f on f.id = n.family_id
    where m.school_id = ${input.schoolId}
    order by m.created_at desc, m.id desc
    limit ${limit}
  `;
  return rows.map((r) => ({
    id: r.id,
    notificationId: r.notification_id,
    channel: r.channel,
    template: r.template,
    to: r.to_address,
    subject: r.subject,
    body: r.body,
    familyId: r.family_id,
    familyName: r.family_name,
    providerMessageId: r.provider_message_id,
    createdAt: r.created_at,
  }));
}

export interface OutboxItem {
  id: string;
  channel: NotificationChannel;
  template: NotificationTemplate;
  to: string;
  familyName: string;
  status: Exclude<NotificationStatus, "sent">;
  attempts: number;
  lastError: string | null;
  /** When the send job runs next (null when it is not queued: failed, or running right now). */
  nextAttemptAt: Date | null;
  createdAt: Date;
}

/** Notifications not delivered yet (pending, retrying) plus failed ones, oldest first. */
export async function listOutbox(
  db: Db,
  input: { schoolId: string; limit?: number },
): Promise<OutboxItem[]> {
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);
  const rows = await db<
    {
      id: string;
      channel: NotificationChannel;
      template: NotificationTemplate;
      to_address: string;
      family_name: string;
      status: Exclude<NotificationStatus, "sent">;
      attempts: number;
      last_error: string | null;
      next_attempt_at: Date | null;
      created_at: Date;
    }[]
  >`
    select n.id, n.channel, n.template, n.to_address, f.name as family_name, n.status, n.attempts, n.last_error,
           case when j.status = 'queued' then j.run_at end as next_attempt_at, n.created_at
    from public.notifications n
    join public.families f on f.id = n.family_id
    left join public.jobs j on j.idempotency_key = 'notify.send:' || n.id::text
    where n.school_id = ${input.schoolId} and n.status <> 'sent'
    order by n.created_at, n.id
    limit ${limit}
  `;
  return rows.map((r) => ({
    id: r.id,
    channel: r.channel,
    template: r.template,
    to: r.to_address,
    familyName: r.family_name,
    status: r.status,
    attempts: r.attempts,
    lastError: r.last_error,
    nextAttemptAt: r.next_attempt_at,
    createdAt: r.created_at,
  }));
}
