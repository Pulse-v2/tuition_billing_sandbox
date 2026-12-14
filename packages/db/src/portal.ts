import type { Cents } from "@tbs/core";
import type { Db } from "./client";
import { toCents } from "./util";

export interface PortalView {
  familyId: string;
  familyName: string;
  balanceCents: Cents;
  /** "visa" / "decline" for the sandbox test cards, "card" for any other saved card, null when none. */
  card: "visa" | "decline" | "card" | null;
  students: {
    id: string;
    firstName: string;
    lastName: string;
    grade: string;
    planName: string | null;
  }[];
  openInvoices: {
    id: string;
    period: string;
    status: "open" | "past_due";
    totalCents: Cents;
    dueDate: string;
    /**
     * "processing": a charge is running or due now; "scheduled": an automatic retry is queued for later (Pay now
     * moves it to now); null: no charge pending.
     */
    chargeState: "processing" | "scheduled" | null;
  }[];
  payments: {
    id: string;
    period: string;
    amountCents: Cents;
    status: "pending" | "succeeded" | "failed";
    failureMessage: string | null;
    createdAt: Date;
  }[];
}

/** What a parent sees about their own family. The caller has already checked the family is theirs. */
export async function getPortalView(db: Db, familyId: string): Promise<PortalView> {
  const [family] = await db<
    { id: string; name: string; balance_cents: string; default_payment_method_id: string | null }[]
  >`
    select f.id, f.name, fl.balance_cents, f.default_payment_method_id
    from public.families f join public.family_list fl on fl.id = f.id
    where f.id = ${familyId}
  `;
  if (!family) throw new Error(`family ${familyId} not found`);

  const [students, invoices, payments] = await Promise.all([
    db<{ id: string; first_name: string; last_name: string; grade: string; plan: string | null }[]>`
      select s.id, s.first_name, s.last_name, s.grade,
             (select p.name from public.enrollments e join public.fee_plans p on p.id = e.fee_plan_id
              where e.student_id = s.id and e.starts_on <= current_date
                and (e.ends_on is null or e.ends_on >= current_date)
              order by e.starts_on desc limit 1) as plan
      from public.students s
      where s.family_id = ${familyId} and s.status = 'active'
      order by s.first_name, s.last_name
    `,
    db<
      {
        id: string;
        period: string;
        status: "open" | "past_due";
        total_cents: string;
        due_date: string;
        charge_state: "processing" | "scheduled" | null;
      }[]
    >`
      select i.id, i.period, i.status, i.total_cents, i.due_date::text as due_date,
             (
               select case when bool_or(j.status = 'running' or j.run_at <= now()) then 'processing'
                           else 'scheduled' end
               from public.jobs j
               where j.type = 'invoice.charge' and j.payload ->> 'invoiceId' = i.id::text
                 and j.status in ('queued', 'running')
               having count(*) > 0
             ) as charge_state
      from public.invoices i
      where i.family_id = ${familyId} and i.status in ('open', 'past_due')
      order by i.period
    `,
    db<
      {
        id: string;
        period: string;
        amount_cents: string;
        status: "pending" | "succeeded" | "failed";
        failure_message: string | null;
        created_at: Date;
      }[]
    >`
      select p.id, i.period, p.amount_cents, p.status, p.failure_message, p.created_at
      from public.payments p join public.invoices i on i.id = p.invoice_id
      where p.family_id = ${familyId}
      order by p.created_at desc, p.id
      limit 50
    `,
  ]);

  const pm = family.default_payment_method_id;
  return {
    familyId: family.id,
    familyName: family.name,
    balanceCents: toCents(family.balance_cents),
    card:
      pm === null
        ? null
        : pm === "pm_card_visa"
          ? "visa"
          : pm === "pm_card_chargeCustomerFail"
            ? "decline"
            : "card",
    students: students.map((s) => ({
      id: s.id,
      firstName: s.first_name,
      lastName: s.last_name,
      grade: s.grade,
      planName: s.plan,
    })),
    openInvoices: invoices.map((i) => ({
      id: i.id,
      period: i.period,
      status: i.status,
      totalCents: toCents(i.total_cents),
      dueDate: i.due_date,
      chargeState: i.charge_state,
    })),
    payments: payments.map((p) => ({
      id: p.id,
      period: p.period,
      amountCents: toCents(p.amount_cents),
      status: p.status,
      failureMessage: p.failure_message,
      createdAt: p.created_at,
    })),
  };
}
