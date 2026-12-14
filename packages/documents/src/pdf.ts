import { formatUsd, type Cents, type Statement } from "@tbs/core";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

export interface InvoicePdfData {
  schoolName: string;
  familyName: string;
  billingEmail: string;
  invoiceId: string;
  period: string;
  dueDate: string;
  lines: readonly { description: string; amountCents: Cents }[];
  subtotalCents: Cents;
  discountCents: Cents;
  totalCents: Cents;
  /** Printed and stored as the PDF dates: pass the invoice's creation time so a re-render is byte-identical. */
  generatedAt: Date;
  timeZone: string;
}

export interface StatementPdfData {
  schoolName: string;
  familyName: string;
  billingEmail: string;
  period: string;
  version: number;
  statement: Statement;
  generatedAt: Date;
  timeZone: string;
}

const PAGE = { width: 612, height: 792, margin: 54 }; // US Letter, 0.75 in margins
const INK = rgb(0.1, 0.1, 0.12);
const MUTED = rgb(0.42, 0.42, 0.46);
const RULE = rgb(0.82, 0.82, 0.85);
const PRODUCER = "Tuition Billing Sandbox";

interface Column {
  x: number;
  width: number;
  align?: "left" | "right";
}

/** A tiny top-to-bottom text layout with automatic page breaks. */
class Writer {
  private page: PDFPage;
  private y: number;

  constructor(
    private readonly doc: PDFDocument,
    private readonly font: PDFFont,
    private readonly bold: PDFFont,
  ) {
    this.page = doc.addPage([PAGE.width, PAGE.height]);
    this.y = PAGE.height - PAGE.margin;
  }

  /** Helvetica only encodes WinAnsi: anything else is printed as "?" instead of failing the whole document. */
  private safe(text: string, font: PDFFont): string {
    try {
      font.encodeText(text);
      return text;
    } catch {
      return [...text]
        .map((ch) => {
          try {
            font.encodeText(ch);
            return ch;
          } catch {
            return "?";
          }
        })
        .join("");
    }
  }

  private fit(text: string, font: PDFFont, size: number, width: number): string {
    let out = this.safe(text, font);
    if (font.widthOfTextAtSize(out, size) <= width) return out;
    while (out.length > 1 && font.widthOfTextAtSize(`${out}...`, size) > width)
      out = out.slice(0, -1);
    return `${out}...`;
  }

  ensure(height: number): void {
    if (this.y - height >= PAGE.margin) return;
    this.page = this.doc.addPage([PAGE.width, PAGE.height]);
    this.y = PAGE.height - PAGE.margin;
  }

  gap(height: number): void {
    this.y -= height;
  }

  text(text: string, opts: { size?: number; bold?: boolean; muted?: boolean } = {}): void {
    const size = opts.size ?? 10;
    const font = opts.bold ? this.bold : this.font;
    this.ensure(size + 4);
    this.y -= size;
    this.page.drawText(this.fit(text, font, size, PAGE.width - 2 * PAGE.margin), {
      x: PAGE.margin,
      y: this.y,
      size,
      font,
      color: opts.muted ? MUTED : INK,
    });
    this.y -= 4;
  }

  row(
    columns: readonly Column[],
    cells: readonly string[],
    opts: { bold?: boolean; muted?: boolean } = {},
  ): void {
    const size = 9.5;
    const font = opts.bold ? this.bold : this.font;
    this.ensure(size + 6);
    this.y -= size;
    columns.forEach((col, i) => {
      const value = this.fit(cells[i] ?? "", font, size, col.width);
      const w = font.widthOfTextAtSize(value, size);
      this.page.drawText(value, {
        x: col.align === "right" ? col.x + col.width - w : col.x,
        y: this.y,
        size,
        font,
        color: opts.muted ? MUTED : INK,
      });
    });
    this.y -= 6;
  }

  rule(): void {
    this.ensure(6);
    this.y -= 2;
    this.page.drawLine({
      start: { x: PAGE.margin, y: this.y },
      end: { x: PAGE.width - PAGE.margin, y: this.y },
      thickness: 0.6,
      color: RULE,
    });
    this.y -= 6;
  }
}

async function newDocument(title: string, generatedAt: Date) {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.setProducer(PRODUCER);
  doc.setCreator(PRODUCER);
  doc.setCreationDate(generatedAt);
  doc.setModificationDate(generatedAt);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  return { doc, writer: new Writer(doc, font, bold) };
}

function formatDate(date: Date, timeZone: string): string {
  return date.toLocaleDateString("en-US", {
    timeZone,
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function header(
  w: Writer,
  data: { schoolName: string; familyName: string; billingEmail: string },
  title: string,
): void {
  w.text(data.schoolName, { size: 16, bold: true });
  w.text(title, { size: 12, muted: true });
  w.gap(10);
  w.text(`Bill to: ${data.familyName}`, { bold: true });
  w.text(data.billingEmail, { muted: true });
  w.gap(8);
}

/** Invoice PDF: who, which month, due date, every line, subtotal, discounts, total. Deterministic bytes. */
export async function renderInvoicePdf(data: InvoicePdfData): Promise<Uint8Array> {
  const { doc, writer: w } = await newDocument(
    `Invoice ${data.period} - ${data.familyName}`,
    data.generatedAt,
  );
  header(w, data, `Tuition invoice ${data.period}`);
  w.text(`Invoice ${data.invoiceId}`, { muted: true, size: 9 });
  w.text(`Issued ${formatDate(data.generatedAt, data.timeZone)}   Due ${data.dueDate}`);
  w.gap(10);

  const cols: Column[] = [
    { x: PAGE.margin, width: 380 },
    { x: PAGE.margin + 384, width: PAGE.width - 2 * PAGE.margin - 384, align: "right" },
  ];
  w.row(cols, ["Description", "Amount"], { bold: true });
  w.rule();
  for (const line of data.lines) w.row(cols, [line.description, formatUsd(line.amountCents)]);
  w.rule();
  w.row(cols, ["Subtotal", formatUsd(data.subtotalCents)]);
  w.row(cols, ["Discounts", formatUsd(-data.discountCents)]);
  w.row(cols, ["Total due", formatUsd(data.totalCents)], { bold: true });
  w.gap(18);
  w.text("Your saved card is charged automatically on the due date.", { muted: true, size: 9 });
  return doc.save();
}

const KIND_LABEL: Record<string, string> = {
  invoice: "Invoice",
  payment: "Payment",
  adjustment: "Adjustment",
  reversal: "Refund / reversal",
};

/** Statement PDF: opening balance, dated movements with running balance, totals per kind, closing balance. */
export async function renderStatementPdf(data: StatementPdfData): Promise<Uint8Array> {
  const s = data.statement;
  const { doc, writer: w } = await newDocument(
    `Statement ${data.period} v${data.version} - ${data.familyName}`,
    data.generatedAt,
  );
  header(w, data, `Account statement ${data.period}`);
  w.text(`Version ${data.version}, generated ${formatDate(data.generatedAt, data.timeZone)}`, {
    muted: true,
    size: 9,
  });
  w.gap(10);

  const inner = PAGE.width - 2 * PAGE.margin;
  const cols: Column[] = [
    { x: PAGE.margin, width: 72 },
    { x: PAGE.margin + 76, width: 96 },
    { x: PAGE.margin + 176, width: inner - 176 - 170 },
    { x: PAGE.margin + inner - 166, width: 78, align: "right" },
    { x: PAGE.margin + inner - 84, width: 84, align: "right" },
  ];
  w.row(cols, ["Date", "Type", "Description", "Amount", "Balance"], { bold: true });
  w.rule();
  w.row(cols, ["", "", "Opening balance", "", formatUsd(s.openingBalanceCents)], { bold: true });
  if (s.lines.length === 0)
    w.row(cols, ["", "", "No activity in this period", "", ""], { muted: true });
  for (const line of s.lines) {
    w.row(cols, [
      formatDate(line.postedAt, data.timeZone),
      KIND_LABEL[line.kind] ?? line.kind,
      line.memo ?? "",
      formatUsd(line.amountCents),
      formatUsd(line.balanceCents),
    ]);
  }
  w.rule();
  w.row(cols, ["", "", "Closing balance", "", formatUsd(s.closingBalanceCents)], { bold: true });
  w.gap(14);

  const totals: Column[] = [
    { x: PAGE.margin, width: 200 },
    { x: PAGE.margin + 204, width: 100, align: "right" },
  ];
  w.text("Totals for the period", { bold: true });
  w.row(totals, ["Charges", formatUsd(s.totals.chargesCents)]);
  w.row(totals, ["Payments", formatUsd(s.totals.paymentsCents)]);
  w.row(totals, ["Adjustments", formatUsd(s.totals.adjustmentsCents)]);
  w.row(totals, ["Refunds and reversals", formatUsd(s.totals.refundsCents)]);
  w.gap(14);
  w.text("A positive balance is owed to the school; a negative balance is a credit.", {
    muted: true,
    size: 9,
  });
  return doc.save();
}
