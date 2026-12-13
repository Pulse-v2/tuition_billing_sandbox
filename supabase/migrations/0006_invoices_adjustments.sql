-- 0006_invoices_adjustments: invoices, their lines, and manual adjustments.
-- Each invoice / adjustment is written in the same transaction as its journal entry (packages/db).

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  family_id uuid not null,
  period text not null check (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  status text not null default 'open' check (status in ('open', 'paid', 'past_due', 'void')),
  subtotal_cents bigint not null check (subtotal_cents >= 0),
  discount_cents bigint not null check (discount_cents >= 0),
  total_cents bigint not null check (total_cents >= 0),
  due_date date not null,
  -- Deferred: the row is written with its entry id first, the entry itself later in the same transaction.
  journal_entry_id uuid references public.journal_entries (id) on delete restrict deferrable initially deferred,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- One invoice per family per month: the billing run relies on this for exactly-once.
  constraint invoices_one_per_family_period unique (family_id, period),
  unique (id, school_id),
  constraint invoices_total_chk check (total_cents = subtotal_cents - discount_cents),
  constraint invoices_family_same_school_fk foreign key (family_id, school_id)
    references public.families (id, school_id) on delete restrict
);

create index invoices_school_period_idx on public.invoices (school_id, period);
create index invoices_status_idx on public.invoices (school_id, status);

create trigger invoices_set_updated_at before update on public.invoices
  for each row execute function private.set_updated_at();

create table public.invoice_lines (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null,
  school_id uuid not null,
  student_id uuid,
  kind text not null check (kind in ('tuition', 'discount')),
  description text not null,
  amount_cents bigint not null,
  position int not null check (position > 0),
  created_at timestamptz not null default now(),
  unique (invoice_id, position),
  constraint invoice_lines_sign_chk check (
    (kind = 'tuition' and amount_cents >= 0) or (kind = 'discount' and amount_cents <= 0)
  ),
  constraint invoice_lines_invoice_same_school_fk foreign key (invoice_id, school_id)
    references public.invoices (id, school_id) on delete cascade,
  constraint invoice_lines_student_same_school_fk foreign key (student_id, school_id)
    references public.students (id, school_id) on delete restrict
);

create index invoice_lines_invoice_id_idx on public.invoice_lines (invoice_id);
create index invoice_lines_student_id_idx on public.invoice_lines (student_id);

-- ---------------------------------------------------------------------------------------------------------
-- Manual adjustment: negative = credit to the family (balance goes down), positive = extra charge.
create table public.adjustments (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  family_id uuid not null,
  amount_cents bigint not null check (amount_cents <> 0),
  reason text not null check (length(trim(reason)) > 0),
  created_by uuid,
  -- Deferred: the row is written with its entry id first, the entry itself later in the same transaction.
  journal_entry_id uuid references public.journal_entries (id) on delete restrict deferrable initially deferred,
  created_at timestamptz not null default now(),
  constraint adjustments_family_same_school_fk foreign key (family_id, school_id)
    references public.families (id, school_id) on delete restrict
);

create index adjustments_family_id_idx on public.adjustments (family_id);
create index adjustments_school_id_idx on public.adjustments (school_id);

-- ---------------------------------------------------------------------------------------------------------
-- Audit actor: auth.uid() for Data API callers; server code (connected as a privileged role, no JWT) sets
-- `app.actor_id` for its transaction so audit rows still name the staff member who acted.
create or replace function private.audit_row()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before jsonb;
  v_after jsonb;
  v_row jsonb;
begin
  if tg_op = 'INSERT' then
    v_after := to_jsonb(new);
    v_row := v_after;
  elsif tg_op = 'UPDATE' then
    v_before := to_jsonb(old);
    v_after := to_jsonb(new);
    v_row := v_after;
    if (v_before - 'updated_at') = (v_after - 'updated_at') then
      return null;
    end if;
  else
    v_before := to_jsonb(old);
    v_row := v_before;
  end if;

  insert into public.audit_log (actor_id, school_id, action, entity, entity_id, before, after)
  values (
    coalesce(auth.uid(), nullif(current_setting('app.actor_id', true), '')::uuid),
    (v_row ->> 'school_id')::uuid,
    lower(tg_op),
    tg_table_name,
    (v_row ->> 'id')::uuid,
    v_before,
    v_after
  );

  return null;
end;
$$;

revoke all on function private.audit_row() from public;

create trigger invoices_audit after insert or update or delete on public.invoices
  for each row execute function private.audit_row();
create trigger adjustments_audit after insert or update or delete on public.adjustments
  for each row execute function private.audit_row();

-- ---------------------------------------------------------------------------------------------------------
-- RLS: staff read their school; parents read their own family's invoices and lines. No direct writes.
alter table public.invoices enable row level security;
alter table public.invoice_lines enable row level security;
alter table public.adjustments enable row level security;

create policy invoices_select on public.invoices
  for select to authenticated
  using (private.is_staff(school_id) or family_id in (select private.auth_family_ids()));

create policy invoice_lines_select on public.invoice_lines
  for select to authenticated
  using (
    private.is_staff(school_id)
    or invoice_id in (
      select i.id from public.invoices i where i.family_id in (select private.auth_family_ids())
    )
  );

create policy adjustments_select_staff on public.adjustments
  for select to authenticated
  using (private.is_staff(school_id));

revoke all on public.invoices, public.invoice_lines, public.adjustments from anon, authenticated;
grant select on public.invoices, public.invoice_lines, public.adjustments to authenticated;
