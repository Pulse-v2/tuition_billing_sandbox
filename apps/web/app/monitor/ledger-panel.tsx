import { formatUsd } from "@tbs/core";
import type { MonitorAggregates } from "./types";
import { Panel, Stat } from "./ui";

/** The books' invariants (must read 0) and the two numbers a bursar cares about. */
export function LedgerPanel({ ledger }: { ledger: MonitorAggregates["ledger"] }) {
  const balanced = ledger.globalTotalCents === 0;
  const clean = ledger.globalImbalanced === 0;
  return (
    <Panel title="Ledger health" aside={balanced && clean ? "balanced" : "CHECK"} className="h-56">
      <div className="grid grid-cols-2 gap-x-4 gap-y-2">
        <Stat
          label="Sum of all lines"
          value={formatUsd(ledger.globalTotalCents)}
          note={balanced ? "✓ must be 0" : "✗ must be 0"}
          tone={balanced ? "ok" : "bad"}
          testId="ledger-global-total"
          dataValue={ledger.globalTotalCents}
        />
        <Stat
          label="Imbalanced entries"
          value={ledger.globalImbalanced}
          note={clean ? "✓ must be 0" : "✗ must be 0"}
          tone={clean ? "ok" : "bad"}
          testId="ledger-imbalanced"
          dataValue={ledger.globalImbalanced}
        />
        <Stat
          label="Accounts receivable"
          value={formatUsd(ledger.receivableCents)}
          note={`${ledger.schoolEntries.toLocaleString("en-US")} entries`}
          testId="ledger-receivable"
          dataValue={ledger.receivableCents}
        />
        <Stat
          label="Cash collected today"
          value={formatUsd(ledger.cashTodayCents)}
          note="card payments"
          testId="ledger-cash-today"
          dataValue={ledger.cashTodayCents}
        />
      </div>
    </Panel>
  );
}
