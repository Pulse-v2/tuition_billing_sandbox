import { buildStatement } from "@tbs/core";
import { PDFParse } from "pdf-parse";
import { describe, expect, it } from "vitest";
import { invoicePdfPath, statementPdfPath } from "./paths";
import { renderInvoicePdf, renderStatementPdf, type InvoicePdfData } from "./pdf";

async function textOf(bytes: Uint8Array): Promise<string> {
  const parser = new PDFParse({ data: bytes });
  try {
    return (await parser.getText()).text;
  } finally {
    await parser.destroy();
  }
}

const invoice: InvoicePdfData = {
  schoolName: "Maple Grove School",
  familyName: "Anderson",
  billingEmail: "parent1@maple.test",
  invoiceId: "00000000-0000-4000-8000-000000000001",
  period: "2026-09",
  dueDate: "2026-09-15",
  lines: [
    { description: "Tuition - Ava Anderson (Standard)", amountCents: 120_000 },
    { description: "Sibling discount 10%", amountCents: -12_000 },
  ],
  subtotalCents: 120_000,
  discountCents: 12_000,
  totalCents: 108_000,
  generatedAt: new Date("2026-09-01T09:00:00Z"),
  timeZone: "America/New_York",
};

describe("renderInvoicePdf", () => {
  it("renders the family, period, lines and total", async () => {
    const bytes = await renderInvoicePdf(invoice);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    const text = await textOf(bytes);
    for (const s of [
      "Maple Grove School",
      "Anderson",
      "2026-09",
      "2026-09-15",
      "$1,200.00",
      "-$120.00",
      "$1,080.00",
    ]) {
      expect(text).toContain(s);
    }
  });

  it("is byte-identical for the same data (safe to re-render on retry)", async () => {
    expect(
      Buffer.from(await renderInvoicePdf(invoice)).equals(
        Buffer.from(await renderInvoicePdf(invoice)),
      ),
    ).toBe(true);
  });

  it("prints characters Helvetica cannot encode as ? instead of failing", async () => {
    const text = await textOf(await renderInvoicePdf({ ...invoice, familyName: "Żółć 李" }));
    expect(text).toContain("?");
  });
});

describe("renderStatementPdf", () => {
  it("renders opening and closing balances and the movements, across pages", async () => {
    const entries = Array.from({ length: 80 }, (_, i) => ({
      postedAt: new Date(Date.UTC(2026, 8, 1, 12, i)),
      kind: i % 2 === 0 ? ("invoice" as const) : ("payment" as const),
      memo: `Movement ${i + 1}`,
      amountCents: i % 2 === 0 ? 1_000 : -1_000,
    }));
    const statement = buildStatement({ openingBalanceCents: 5_000, entries });
    const text = await textOf(
      await renderStatementPdf({
        schoolName: "Maple Grove School",
        familyName: "Anderson",
        billingEmail: "parent1@maple.test",
        period: "2026-09",
        version: 2,
        statement,
        generatedAt: new Date("2026-10-01T12:00:00Z"),
        timeZone: "America/New_York",
      }),
    );
    expect(text).toContain("Opening balance");
    expect(text).toContain("Closing balance");
    expect(text).toContain("$50.00");
    expect(text).toContain("Movement 80");
    expect(text).toContain("Version 2");
  });
});

describe("paths", () => {
  const ids = { schoolId: invoice.invoiceId, familyId: invoice.invoiceId };
  it("builds the bucket layout", () => {
    expect(invoicePdfPath({ ...ids, invoiceId: invoice.invoiceId, period: "2026-09" })).toBe(
      `${ids.schoolId}/${ids.familyId}/invoices/2026-09-${invoice.invoiceId}.pdf`,
    );
    expect(statementPdfPath({ ...ids, period: "2026-09", version: 3 })).toMatch(
      /statements\/2026-09-v3\.pdf$/,
    );
  });
  it("rejects anything that is not a uuid or period", () => {
    expect(() => invoicePdfPath({ ...ids, invoiceId: "../x", period: "2026-09" })).toThrow();
    expect(() => statementPdfPath({ ...ids, period: "2026-13", version: 1 })).toThrow();
    expect(() => statementPdfPath({ ...ids, period: "2026-09", version: 0 })).toThrow();
  });
});
