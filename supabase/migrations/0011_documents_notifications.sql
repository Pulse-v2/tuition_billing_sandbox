-- Phase 7: PDF documents and notifications.
--
-- documents      — invoice PDFs and monthly statements kept in the private Storage bucket `documents`. The row points
--                  at the object; downloads go through a route that checks access, then hands out a 60 s signed URL.
-- notifications  — the outbox of family emails/SMS. Written in the same transaction as the event that caused it
--                  (invoice issued, payment failed…); a `notify.send` job delivers it. Unique idempotency_key, so a
--                  replayed event never notifies twice.
-- mailbox        — what the fake email/SMS providers "delivered" (demo inbox at /monitor/mailbox). Append-only; one
--                  row per notification at most, so a send retried after a crash never delivers twice.

-- ---------------------------------------------------------------------------------------------------------
create table public.documents (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  family_id uuid not null,
  kind text not null check (kind in ('invoice', 'statement')),
  period text not null check (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  invoice_id uuid unique references public.invoices (id) on delete restrict,
  storage_path text not null unique check (length(storage_path) > 0),
  -- Statements are re-generated as versions (v1, v2…) when new activity lands in the period; invoices stay at 1.
  version integer not null default 1 check (version >= 1),
  -- Statements: how many receivable lines up to the period end were included. More lines later → a new version.
  ledger_line_count integer check (ledger_line_count >= 0),
  byte_size integer not null check (byte_size > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  generated_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint documents_family_same_school_fk foreign key (family_id, school_id)
    references public.families (id, school_id) on delete restrict,
  constraint documents_invoice_has_invoice check ((kind = 'invoice') = (invoice_id is not null)),
  constraint documents_statement_has_count check ((kind = 'statement') = (ledger_line_count is not null))
);

create unique index documents_one_statement_per_period on public.documents (family_id, period)
  where kind = 'statement';
create index documents_family_idx on public.documents (family_id, period desc);

comment on table public.documents is
  'Invoice PDFs and statements in the private Storage bucket "documents". Written by the worker only.';

create trigger documents_set_updated_at before update on public.documents
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------------------------------------
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  family_id uuid not null,
  invoice_id uuid references public.invoices (id) on delete restrict,
  channel text not null check (channel in ('email', 'sms')),
  template text not null check (
    template in ('invoice_issued', 'payment_succeeded', 'payment_failed', 'past_due', 'balance_reminder')
  ),
  to_address text not null check (length(trim(to_address)) > 0),
  subject text,
  body text not null check (length(body) > 0),
  status text not null default 'pending' check (status in ('pending', 'retrying', 'sent', 'failed')),
  provider text,
  provider_message_id text,
  attempts integer not null default 0 check (attempts >= 0),
  last_error text,
  idempotency_key text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  constraint notifications_family_same_school_fk foreign key (family_id, school_id)
    references public.families (id, school_id) on delete restrict,
  constraint notifications_email_has_subject check ((channel = 'email') = (subject is not null)),
  constraint notifications_sent_has_time check ((status = 'sent') = (sent_at is not null))
);

create index notifications_school_open_idx on public.notifications (school_id, created_at desc)
  where status in ('pending', 'retrying');
create index notifications_family_idx on public.notifications (family_id, created_at desc);

create trigger notifications_set_updated_at before update on public.notifications
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------------------------------------
create table public.mailbox (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools (id) on delete restrict,
  notification_id uuid not null unique references public.notifications (id) on delete restrict,
  channel text not null check (channel in ('email', 'sms')),
  to_address text not null,
  subject text,
  body text not null,
  provider_message_id text not null,
  created_at timestamptz not null default now()
);

create index mailbox_school_created_idx on public.mailbox (school_id, created_at desc);

create trigger mailbox_append_only before update or delete on public.mailbox
  for each row execute function private.forbid_mutation();

-- ---------------------------------------------------------------------------------------------------------
-- RLS. Staff of the school read all three; a parent reads only their own family's documents. Nobody writes through
-- the Data API: the worker and the route handlers write as the server role.
alter table public.documents enable row level security;
alter table public.notifications enable row level security;
alter table public.mailbox enable row level security;

create policy documents_select on public.documents
  for select to authenticated
  using (private.is_staff(school_id) or family_id in (select private.auth_family_ids()));

create policy notifications_select_staff on public.notifications
  for select to authenticated
  using (private.is_staff(school_id));

create policy mailbox_select_staff on public.mailbox
  for select to authenticated
  using (private.is_staff(school_id));

revoke all on public.documents, public.notifications, public.mailbox from anon, authenticated;
grant select on public.documents, public.notifications, public.mailbox to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Storage: private bucket, PDF only, 5 MB. No storage.objects policies, so no browser role can list or read it;
-- the service role uploads (worker) and signs short-lived download URLs (web, after its own access check).
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('documents', 'documents', false, 5242880, array['application/pdf'])
    on conflict (id) do update
      set public = false, file_size_limit = excluded.file_size_limit,
          allowed_mime_types = excluded.allowed_mime_types;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- Realtime for /monitor/mailbox (delivered messages + the outbox of pending/retrying ones) and the documents panels.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.mailbox, public.notifications, public.documents;
  end if;
end;
$$;
