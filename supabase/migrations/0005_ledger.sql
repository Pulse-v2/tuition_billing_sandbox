-- 0005_ledger: append-only double-entry ledger.
--
-- Sign convention: debit positive, credit negative. Every journal entry's lines sum to exactly 0 and there are at
-- least 2 of them; a deferred constraint trigger checks this at commit. Ledger rows are never updated or deleted:
-- corrections are new (reversing) entries.

create table public.ledger_accounts (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools (id) on delete restrict,
  family_id uuid,
  code text not null check (
    code in ('accounts_receivable', 'tuition_revenue', 'discounts_given', 'cash_stripe', 'adjustments')
  ),
  created_at timestamptz not null default now(),
  unique (id, school_id),
  constraint ledger_accounts_one_per_code unique nulls not distinct (school_id, family_id, code),
  -- AR is per family; every other account is school-level.
  constraint ledger_accounts_family_chk check ((code = 'accounts_receivable') = (family_id is not null)),
  constraint ledger_accounts_family_same_school_fk foreign key (family_id, school_id)
    references public.families (id, school_id) on delete restrict
);

create index ledger_accounts_family_id_idx on public.ledger_accounts (family_id);

-- ---------------------------------------------------------------------------------------------------------
create table public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools (id) on delete restrict,
  kind text not null check (kind in ('invoice', 'adjustment', 'payment', 'reversal')),
  ref_type text,
  ref_id uuid,
  idempotency_key text not null unique check (length(idempotency_key) > 0),
  memo text,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (id, school_id)
);

create index journal_entries_school_created_idx on public.journal_entries (school_id, created_at desc);
create index journal_entries_ref_idx on public.journal_entries (ref_type, ref_id);

create table public.journal_lines (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null,
  school_id uuid not null,
  account_id uuid not null,
  amount_cents bigint not null check (amount_cents <> 0),
  created_at timestamptz not null default now(),
  -- A line can only post to its own entry's school, and to an account of that school.
  constraint journal_lines_entry_same_school_fk foreign key (entry_id, school_id)
    references public.journal_entries (id, school_id) on delete restrict,
  constraint journal_lines_account_same_school_fk foreign key (account_id, school_id)
    references public.ledger_accounts (id, school_id) on delete restrict
);

create index journal_lines_entry_id_idx on public.journal_lines (entry_id);
create index journal_lines_account_id_idx on public.journal_lines (account_id);
create index journal_lines_school_id_idx on public.journal_lines (school_id);

-- ---------------------------------------------------------------------------------------------------------
-- Balance check, deferred to commit so an entry and its lines can be inserted in any order within a transaction.
create or replace function private.check_entry_balanced()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_entry_id uuid;
  v_count bigint;
  v_sum numeric;
begin
  -- NEW has a different shape per table; branch so plpgsql only resolves the field that exists.
  if tg_table_name = 'journal_entries' then
    v_entry_id := new.id;
  else
    v_entry_id := new.entry_id;
  end if;

  select count(*), coalesce(sum(l.amount_cents), 0)
    into v_count, v_sum
  from public.journal_lines l
  where l.entry_id = v_entry_id;

  if v_count < 2 or v_sum <> 0 then
    raise exception 'journal entry % is unbalanced: % line(s) summing to %', v_entry_id, v_count, v_sum
      using errcode = '23514';
  end if;

  return null;
end;
$$;

create constraint trigger journal_entries_balanced
  after insert on public.journal_entries
  deferrable initially deferred
  for each row execute function private.check_entry_balanced();

create constraint trigger journal_lines_balanced
  after insert on public.journal_lines
  deferrable initially deferred
  for each row execute function private.check_entry_balanced();

-- Append-only, for every role (function from 0003).
create trigger journal_entries_append_only before update or delete on public.journal_entries
  for each row execute function private.forbid_mutation();
create trigger journal_lines_append_only before update or delete on public.journal_lines
  for each row execute function private.forbid_mutation();

revoke all on function private.check_entry_balanced() from public;

-- ---------------------------------------------------------------------------------------------------------
-- Views run with the caller's privileges and RLS (security_invoker), so they never widen access.

-- Accounts-receivable balance per family: what the family owes (positive) or is owed (negative).
create view public.family_balances
with (security_invoker = true) as
select
  f.school_id,
  f.id as family_id,
  coalesce(sum(l.amount_cents), 0)::bigint as balance_cents
from public.families f
left join public.ledger_accounts a on a.family_id = f.id and a.code = 'accounts_receivable'
left join public.journal_lines l on l.account_id = a.id
group by f.school_id, f.id;

-- One row per school plus a global row (school_id null). total_cents and imbalanced_entries must both be 0.
create view public.ledger_health
with (security_invoker = true) as
with per_entry as (
  select e.id, e.school_id, count(l.id) as line_count, coalesce(sum(l.amount_cents), 0) as total
  from public.journal_entries e
  left join public.journal_lines l on l.entry_id = e.id
  group by e.id, e.school_id
)
select
  school_id,
  coalesce(sum(total), 0)::bigint as total_cents,
  (count(*) filter (where total <> 0))::int as imbalanced_entries,
  (count(*) filter (where line_count < 2))::int as entries_without_lines,
  count(*)::int as entries
from per_entry
group by grouping sets ((school_id), ());

-- ---------------------------------------------------------------------------------------------------------
-- RLS: staff read their school's ledger; a parent reads only their own AR account and its lines.
-- Nobody writes through the Data API: server code posts entries after its own role checks.
alter table public.ledger_accounts enable row level security;
alter table public.journal_entries enable row level security;
alter table public.journal_lines enable row level security;

create policy ledger_accounts_select on public.ledger_accounts
  for select to authenticated
  using (private.is_staff(school_id) or family_id in (select private.auth_family_ids()));

create policy journal_entries_select_staff on public.journal_entries
  for select to authenticated
  using (private.is_staff(school_id));

create policy journal_lines_select on public.journal_lines
  for select to authenticated
  using (
    private.is_staff(school_id)
    or account_id in (
      select a.id from public.ledger_accounts a
      where a.family_id in (select private.auth_family_ids())
    )
  );

revoke all on public.ledger_accounts, public.journal_entries, public.journal_lines from anon, authenticated;
grant select on public.ledger_accounts, public.journal_entries, public.journal_lines to authenticated;
revoke all on public.family_balances, public.ledger_health from anon, authenticated;
grant select on public.family_balances, public.ledger_health to authenticated;
