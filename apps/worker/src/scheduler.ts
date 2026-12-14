import { currentPeriod, localDayOfMonth } from "@tbs/core";
import { enqueue, JOB_TYPES, scheduledBillingKey, withTransaction, type Db } from "@tbs/db";

export interface ScheduleBillingResult {
  /** School ids for which a new billing.run job was enqueued. */
  enqueued: string[];
  /** Due schools that already had this period's scheduled job. */
  existing: string[];
  /** Schools whose billing day has not come yet this month. */
  notDue: string[];
}

/**
 * Enqueue this month's billing.run for every school on or after its billing day (school time zone).
 * Idempotent: the key `billing:{school}:{period}` allows one scheduled run per school and period, so calling this
 * every minute — or from several workers — enqueues each month exactly once.
 */
export async function scheduleBilling(
  db: Db,
  now: Date,
  options: { schoolIds?: readonly string[] } = {},
): Promise<ScheduleBillingResult> {
  const schools = options.schoolIds
    ? await db<{ id: string; timezone: string; billing_day: number }[]>`
        select id, timezone, billing_day from public.schools
        where id = any(${options.schoolIds as string[]}::uuid[]) order by id`
    : await db<{ id: string; timezone: string; billing_day: number }[]>`
        select id, timezone, billing_day from public.schools order by id`;

  const result: ScheduleBillingResult = { enqueued: [], existing: [], notDue: [] };
  for (const school of schools) {
    if (localDayOfMonth(now, school.timezone) < school.billing_day) {
      result.notDue.push(school.id);
      continue;
    }
    const period = currentPeriod(now, school.timezone);
    const { created } = await withTransaction(db, (tx) =>
      enqueue(tx, {
        type: JOB_TYPES.billingRun,
        schoolId: school.id,
        payload: { schoolId: school.id, period, actorId: null },
        idempotencyKey: scheduledBillingKey(school.id, period),
        now,
      }),
    );
    (created ? result.enqueued : result.existing).push(school.id);
  }
  return result;
}
