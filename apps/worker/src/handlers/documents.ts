import { createHash } from "node:crypto";
import { buildStatement } from "@tbs/core";
import {
  documentInvoicePdfPayload,
  documentStatementPdfPayload,
  loadInvoicePdfSource,
  loadStatementSource,
  lockStatement,
  saveInvoiceDocument,
  saveStatementDocument,
  withTransaction,
} from "@tbs/db";
import {
  invoicePdfPath,
  renderInvoicePdf,
  renderStatementPdf,
  statementPdfPath,
  type StorageClient,
} from "@tbs/documents";
import { defineHandler, type RegisteredHandler } from "./types";

const PDF = "application/pdf";
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/**
 * document.invoice_pdf — render the invoice, upload it (overwrite: same path, same bytes on a retry, because the
 * PDF is dated with the invoice's creation time), then upsert its documents row.
 */
export function invoicePdfHandler(storage: StorageClient): RegisteredHandler {
  return defineHandler(documentInvoicePdfPayload, async (payload, ctx) => {
    const source = await loadInvoicePdfSource(ctx.db, payload.invoiceId);
    const bytes = await renderInvoicePdf({ ...source, generatedAt: source.createdAt });
    const storagePath = invoicePdfPath(source);
    await storage.upload(storagePath, bytes, PDF);
    const doc = await saveInvoiceDocument(ctx.db, {
      schoolId: source.schoolId,
      familyId: source.familyId,
      invoiceId: source.invoiceId,
      period: source.period,
      storagePath,
      byteSize: bytes.byteLength,
      sha256: sha256(bytes),
      generatedAt: source.createdAt,
    });
    ctx.log.info(
      { family_id: source.familyId, document_id: doc.id, bytes: bytes.byteLength },
      "invoice PDF stored",
    );
    return { documentId: doc.id, storagePath, bytes: bytes.byteLength };
  });
}

/**
 * document.statement_pdf — under a per-(family, period) lock: if the stored statement already covers every
 * receivable line up to the period end, nothing to do; otherwise write the next version (new immutable object) and
 * point the row at it.
 */
export function statementPdfHandler(storage: StorageClient): RegisteredHandler {
  return defineHandler(documentStatementPdfPayload, async (payload, ctx) => {
    return withTransaction(ctx.db, async (tx) => {
      const existing = await lockStatement(tx, payload.familyId, payload.period);
      const source = await loadStatementSource(tx, payload.familyId, payload.period);
      if (existing && existing.ledgerLineCount === source.ledgerLineCount) {
        return { documentId: existing.id, version: existing.version, unchanged: true };
      }
      const version = (existing?.version ?? 0) + 1;
      const statement = buildStatement({
        openingBalanceCents: source.openingBalanceCents,
        entries: source.entries,
      });
      const generatedAt = ctx.now();
      const bytes = await renderStatementPdf({ ...source, version, statement, generatedAt });
      const storagePath = statementPdfPath({ ...source, version });
      await storage.upload(storagePath, bytes, PDF);
      const doc = await saveStatementDocument(tx, {
        schoolId: source.schoolId,
        familyId: source.familyId,
        period: source.period,
        version,
        ledgerLineCount: source.ledgerLineCount,
        storagePath,
        byteSize: bytes.byteLength,
        sha256: sha256(bytes),
        generatedAt,
      });
      ctx.log.info(
        { family_id: source.familyId, document_id: doc.id, version },
        "statement PDF stored",
      );
      return { documentId: doc.id, version, storagePath, bytes: bytes.byteLength };
    });
  });
}
