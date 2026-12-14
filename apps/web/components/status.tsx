import { Badge, type Tone } from "@/app/monitor/ui";

const INVOICE_TONE: Record<string, Tone> = {
  open: "running",
  paid: "ok",
  past_due: "bad",
  void: "idle",
};
const PAYMENT_TONE: Record<string, Tone> = { pending: "running", succeeded: "ok", failed: "bad" };
const FAMILY_TONE: Record<string, Tone> = { active: "ok", inactive: "idle", archived: "idle" };

export function InvoiceStatus({ status }: { status: string }) {
  return <Badge tone={INVOICE_TONE[status] ?? "idle"}>{status.replace("_", " ")}</Badge>;
}

export function PaymentStatus({ status }: { status: string }) {
  return <Badge tone={PAYMENT_TONE[status] ?? "idle"}>{status}</Badge>;
}

export function FamilyStatus({ status }: { status: string }) {
  return <Badge tone={FAMILY_TONE[status] ?? "idle"}>{status}</Badge>;
}
