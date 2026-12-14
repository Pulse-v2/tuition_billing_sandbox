import { ValidationError } from "./errors";

/** A billing period: one calendar month, "YYYY-MM". */
export type Period = string;

const PERIOD_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function isPeriod(value: unknown): value is Period {
  return typeof value === "string" && PERIOD_RE.test(value);
}

export function parsePeriod(period: string): { year: number; month: number } {
  const match = PERIOD_RE.exec(period);
  if (!match) throw new ValidationError(`period must be YYYY-MM, got "${period}"`);
  return { year: Number(match[1]), month: Number(match[2]) };
}

/** First and last calendar day of the period as ISO dates ("YYYY-MM-DD"). */
export function periodBounds(period: Period): { start: string; end: string } {
  const { year, month } = parsePeriod(period);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, "0");
  return { start: `${year}-${mm}-01`, end: `${year}-${mm}-${String(lastDay).padStart(2, "0")}` };
}

/** The period containing `now` in the given IANA time zone (a school's local month). */
export function currentPeriod(now: Date, timeZone: string): Period {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  if (!year || !month)
    throw new Error(`could not resolve period for ${now.toISOString()} in ${timeZone}`);
  return `${year}-${month}`;
}

/** Invoices for a period are due on the 15th of that month. */
export const DUE_DAY_OF_MONTH = 15;

export function dueDateForPeriod(period: Period): string {
  parsePeriod(period);
  return `${period}-${String(DUE_DAY_OF_MONTH).padStart(2, "0")}`;
}

/** Day of the month (1–31) of `now` in the given IANA time zone. */
export function localDayOfMonth(now: Date, timeZone: string): number {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, day: "numeric" })
    .formatToParts(now)
    .find((p) => p.type === "day")?.value;
  if (!day) throw new Error(`could not resolve day for ${now.toISOString()} in ${timeZone}`);
  return Number(day);
}
