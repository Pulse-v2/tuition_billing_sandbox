import type { FamilyDocument } from "@tbs/db";
import { Panel } from "@/app/monitor/ui";
import { GenerateStatement } from "./generate-statement";

/**
 * Invoice PDFs and statements of one family, with download links (each goes through the access-checked download
 * route, which redirects to a 60-second signed URL) and a "Generate statement" month picker.
 */
export function DocumentsPanel({
  documents,
  pendingPeriods,
  generateUrl,
  currentPeriod,
}: {
  documents: FamilyDocument[];
  pendingPeriods: string[];
  /** POST endpoint taking { period }. */
  generateUrl: string;
  /** The school's current month: the latest a statement can be asked for. */
  currentPeriod: string;
}) {
  const statements = documents.filter((d) => d.kind === "statement");
  const invoices = documents.filter((d) => d.kind === "invoice");
  return (
    <Panel title="Documents">
      <div className="flex flex-col gap-4">
        <GenerateStatement url={generateUrl} max={currentPeriod} pendingPeriods={pendingPeriods} />
        <div className="grid gap-4 md:grid-cols-2">
          <DocumentList
            title="Statements"
            empty="No statements yet."
            items={statements.map((d) => ({
              id: d.id,
              testId: `statement-${d.period}`,
              label: `Statement ${d.period}`,
              detail: `v${d.version} · ${formatSize(d.byteSize)}`,
            }))}
          />
          <DocumentList
            title="Invoice PDFs"
            empty="Invoice PDFs appear here after billing."
            items={invoices.map((d) => ({
              id: d.id,
              testId: `invoice-pdf-${d.period}`,
              label: `Invoice ${d.period}`,
              detail: formatSize(d.byteSize),
            }))}
          />
        </div>
      </div>
    </Panel>
  );
}

function formatSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

function DocumentList({
  title,
  empty,
  items,
}: {
  title: string;
  empty: string;
  items: { id: string; testId: string; label: string; detail: string }[];
}) {
  return (
    <div>
      <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
        {title}
      </h3>
      {items.length === 0 ? (
        <p className="text-sm text-slate-500">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-1 text-sm">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex items-center justify-between gap-3"
              data-testid={item.testId}
            >
              <a
                href={`/api/documents/${item.id}/download`}
                className="font-medium text-blue-700 hover:underline"
                // A new tab: the PDF opens in the browser viewer from the signed URL.
                target="_blank"
                rel="noreferrer"
              >
                {item.label} (PDF)
              </a>
              <span className="text-xs text-slate-500">{item.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
