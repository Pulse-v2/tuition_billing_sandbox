-- Phase 4: card payments through Stripe (test mode) and the webhook inbox.
--
-- invoice.charge (worker) creates a PaymentIntent and records a pending payment; Stripe reports the outcome by
-- webhook; POST /api/webhooks/stripe stores the event here and enqueues stripe.event.process, which applies it
-- (payment status, invoice status, ledger entry) in one transaction.

-- ---------------------------------------------------------------------------------------------------------
alter table public.families
  add column default_payment_method_id text;

comment on column public.families.default_payment_method_id is
  'Stripe PaymentMethod charged off-session for this family''s invoices (set by pnpm stripe:seed).';

-- ---------------------------------------------------------------------------------------------------------
create table public.payments (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  invoice_id uuid not null,
  family_id uuid not null,
  amount_cents bigint not null check (amount_cents > 0),
  status text not null default 'pending' check (status in ('pending', 'succeeded', 'failed')),
  stripe_payment_intent_id text not null unique,
  attempt_no integer not null check (attempt_no >= 1),
  failure_code text,
  failure_message text,
  -- Set when the payment succeeds; the entry is posted in the same transaction.
  journal_entry_id uuid references public.journal_entries (id) on delete restrict deferrable initially deferred,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- One PaymentIntent per invoice attempt: the charge job and the webhook both upsert on this.
  constraint payments_one_per_attempt unique (invoice_id, attempt_no),
  constraint payments_invoice_same_school_fk foreign key (invoice_id, school_id)
    references public.invoices (id, school_id) on delete restrict,
  constraint payments_family_same_school_fk foreign key (family_id, school_id)
    references public.families (id, school_id) on delete restrict,
  constraint payments_succeeded_has_entry check (status <> 'succeeded' or journal_entry_id is not null)
);

create index payments_school_idx on public.payments (school_id, created_at desc);
create index payments_family_idx on public.payments (family_id);

create trigger payments_set_updated_at before update on public.payments
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------------------------------------
-- Inbox of Stripe events. stripe_event_id is unique: a redelivered event only bumps duplicate_count, so each
-- event is processed exactly once.
create table public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  stripe_event_id text not null unique check (length(stripe_event_id) > 0),
  type text not null,
  -- From the event's metadata.school_id (our PaymentIntents carry it); null for events we did not create.
  school_id uuid references public.schools (id) on delete cascade,
  payload jsonb not null,
  status text not null default 'received'
    check (status in ('received', 'processed', 'ignored', 'failed')),
  error text,
  duplicate_count integer not null default 0 check (duplicate_count >= 0),
  last_duplicate_at timestamptz,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint webhook_events_done_has_time
    check (status in ('received', 'failed') or processed_at is not null)
);

create index webhook_events_school_received_idx on public.webhook_events (school_id, received_at desc);

create trigger webhook_events_set_updated_at before update on public.webhook_events
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------------------------------------
-- RLS: staff read their school; parents read their own family's payments. No direct writes from the browser:
-- the webhook route (signature-verified) and the worker write as the server role.
alter table public.payments enable row level security;
alter table public.webhook_events enable row level security;

create policy payments_select on public.payments
  for select to authenticated
  using (private.is_staff(school_id) or family_id in (select private.auth_family_ids()));

create policy webhook_events_select_staff on public.webhook_events
  for select to authenticated
  using (school_id is not null and private.is_staff(school_id));

revoke all on public.payments, public.webhook_events from anon, authenticated;
grant select on public.payments, public.webhook_events to authenticated;

-- ---------------------------------------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.webhook_events;
  end if;
end;
$$;
