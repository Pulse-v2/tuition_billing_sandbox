import { isPeriod } from "@tbs/core";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function check(ids: Record<string, string>, period: string): void {
  for (const [name, id] of Object.entries(ids)) {
    if (!UUID.test(id)) throw new Error(`${name} must be a uuid, got "${id}"`);
  }
  if (!isPeriod(period)) throw new Error(`period must be YYYY-MM, got "${period}"`);
}

/** `{school}/{family}/invoices/{period}-{invoice}.pdf` in the `documents` bucket. */
export function invoicePdfPath(input: {
  schoolId: string;
  familyId: string;
  invoiceId: string;
  period: string;
}): string {
  check(
    { schoolId: input.schoolId, familyId: input.familyId, invoiceId: input.invoiceId },
    input.period,
  );
  return `${input.schoolId}/${input.familyId}/invoices/${input.period}-${input.invoiceId}.pdf`;
}

/** `{school}/{family}/statements/{period}-v{n}.pdf`: each version is a new, immutable object. */
export function statementPdfPath(input: {
  schoolId: string;
  familyId: string;
  period: string;
  version: number;
}): string {
  check({ schoolId: input.schoolId, familyId: input.familyId }, input.period);
  if (!Number.isSafeInteger(input.version) || input.version < 1)
    throw new Error("version must be >= 1");
  return `${input.schoolId}/${input.familyId}/statements/${input.period}-v${input.version}.pdf`;
}
