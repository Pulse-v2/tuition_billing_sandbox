import type { MonitorAggregates } from "./types";
import { Panel, Stat } from "./ui";

export function WebhooksPanel({ webhooks }: { webhooks: MonitorAggregates["webhooks"] }) {
  return (
    <Panel
      title="Stripe webhooks"
      aside={`${webhooks.received.toLocaleString("en-US")} events`}
      className="h-56"
    >
      <div className="grid grid-cols-2 gap-x-4 gap-y-2">
        <Stat
          label="Processed"
          value={webhooks.processed}
          note={webhooks.ignored ? `+ ${webhooks.ignored} ignored` : "applied once each"}
          tone="ok"
          testId="webhook-count-processed"
          dataValue={webhooks.processed}
        />
        <Stat
          label="Waiting"
          value={webhooks.pending}
          note="stored, not yet applied"
          tone={webhooks.pending ? "running" : "idle"}
          testId="webhook-count-pending"
          dataValue={webhooks.pending}
        />
        <Stat
          label="Duplicates"
          value={webhooks.duplicates}
          note="redeliveries, ignored"
          tone={webhooks.duplicates ? "warn" : "idle"}
          testId="webhook-count-duplicates"
          dataValue={webhooks.duplicates}
        />
        <Stat
          label="Failed"
          value={webhooks.failed}
          note="could not be applied"
          tone={webhooks.failed ? "bad" : "idle"}
          testId="webhook-count-failed"
          dataValue={webhooks.failed}
        />
      </div>
    </Panel>
  );
}
