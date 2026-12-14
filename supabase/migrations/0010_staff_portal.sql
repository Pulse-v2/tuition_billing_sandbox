-- Phase 6: staff families list and parent portal.
-- Search indexes, keyset-sort indexes and the family_list view the list query and RLS share. No new money tables.

create extension if not exists pg_trgm with schema extensions;

-- Search: case-insensitive substring match (ilike '%q%') on family name, billing email and student full name.
create index families_name_trgm_idx on public.families using gin (name extensions.gin_trgm_ops);
create index families_email_trgm_idx on public.families using gin (billing_email extensions.gin_trgm_ops);
create index students_full_name_trgm_idx on public.students
  using gin ((first_name || ' ' || last_name) extensions.gin_trgm_ops);

-- Keyset pagination: (sort key, id) per school.
create index families_school_name_id_idx on public.families (school_id, name, id);
create index families_school_created_id_idx on public.families (school_id, created_at, id);

-- One row per family with its receivable balance, past-due flag and students. security_invoker: callers see only
-- the families (and ledger lines) their RLS policies allow.
create view public.family_list
with (security_invoker = true) as
select
  f.id,
  f.school_id,
  f.name,
  f.billing_email,
  f.status,
  f.created_at,
  coalesce((
    select sum(l.amount_cents)
    from public.ledger_accounts a
    join public.journal_lines l on l.account_id = a.id
    where a.family_id = f.id and a.code = 'accounts_receivable'
  ), 0)::bigint as balance_cents,
  exists (
    select 1 from public.invoices i where i.family_id = f.id and i.status = 'past_due'
  ) as has_past_due,
  coalesce((
    select string_agg(s.first_name || ' ' || s.last_name, ', ' order by s.first_name, s.last_name)
    from public.students s
    where s.family_id = f.id
  ), '') as student_names
from public.families f;

revoke all on public.family_list from anon, authenticated;
grant select on public.family_list to authenticated;
