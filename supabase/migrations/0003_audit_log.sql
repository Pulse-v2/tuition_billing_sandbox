-- 0003_audit_log: append-only audit trail of who changed what.

create table public.audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid,                        -- auth.uid(); null for service code, migrations and seeds
  school_id uuid not null references public.schools (id) on delete restrict,
  action text not null check (action in ('insert', 'update', 'delete')),
  entity text not null,                 -- table name
  entity_id uuid not null,
  before jsonb,
  after jsonb,
  created_at timestamptz not null default now()
);

create index audit_log_school_created_idx on public.audit_log (school_id, created_at desc);
create index audit_log_entity_idx on public.audit_log (entity, entity_id);

-- ---------------------------------------------------------------------------------------------------------
-- Shared guard for append-only tables (audit_log now, journal tables in Phase 2).
-- Applies to every role, superusers included.
create or replace function private.forbid_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% on %.% is not allowed: table is append-only', tg_op, tg_table_schema, tg_table_name
    using errcode = 'P0001', hint = 'Write a new row instead (e.g. a reversing entry).';
end;
$$;

create trigger audit_log_append_only before update or delete on public.audit_log
  for each row execute function private.forbid_mutation();

-- ---------------------------------------------------------------------------------------------------------
-- Generic row audit. Audited tables must have uuid columns `id` and `school_id`.
-- Runs as definer so callers never need (and never get) write access to audit_log.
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
    -- Skip no-op updates (only updated_at moved).
    if (v_before - 'updated_at') = (v_after - 'updated_at') then
      return null;
    end if;
  else
    v_before := to_jsonb(old);
    v_row := v_before;
  end if;

  insert into public.audit_log (actor_id, school_id, action, entity, entity_id, before, after)
  values (
    auth.uid(),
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

create trigger families_audit after insert or update or delete on public.families
  for each row execute function private.audit_row();
create trigger memberships_audit after insert or update or delete on public.memberships
  for each row execute function private.audit_row();
create trigger guardians_audit after insert or update or delete on public.guardians
  for each row execute function private.audit_row();
create trigger students_audit after insert or update or delete on public.students
  for each row execute function private.audit_row();
create trigger fee_plans_audit after insert or update or delete on public.fee_plans
  for each row execute function private.audit_row();
create trigger enrollments_audit after insert or update or delete on public.enrollments
  for each row execute function private.audit_row();
create trigger discounts_audit after insert or update or delete on public.discounts
  for each row execute function private.audit_row();
create trigger family_discounts_audit after insert or update or delete on public.family_discounts
  for each row execute function private.audit_row();
create trigger student_discounts_audit after insert or update or delete on public.student_discounts
  for each row execute function private.audit_row();
