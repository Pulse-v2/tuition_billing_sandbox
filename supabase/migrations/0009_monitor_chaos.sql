-- Phase 5: System Monitor and Chaos panel.
--
-- chaos_flags  — switches an admin sets from the Chaos panel; the worker reads them when it runs a job (only when
--                the worker's CHAOS_ENABLED=true). Absent or expired = off. Per school.
-- ops_actions  — append-only log of staff operational actions (chaos actions, retrying a dead job). Feeds the
--                Monitor timeline (⚡ for chaos) and is audited like every staff-facing mutation.

-- ---------------------------------------------------------------------------------------------------------
create table public.chaos_flags (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools (id) on delete cascade,
  key text not null check (key in ('delay_webhooks', 'kill_next_charge', 'email_outage')),
  params jsonb not null default '{}'::jsonb check (jsonb_typeof(params) = 'object'),
  -- Null = until cleared. kill_next_charge is also one-shot: the worker deletes it when it fires.
  expires_at timestamptz,
  set_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chaos_flags_one_per_key unique (school_id, key)
);

comment on table public.chaos_flags is
  'Chaos switches per school (Monitor → Chaos panel). Only obeyed by workers started with CHAOS_ENABLED=true.';

create trigger chaos_flags_set_updated_at before update on public.chaos_flags
  for each row execute function private.set_updated_at();
create trigger chaos_flags_audit after insert or update or delete on public.chaos_flags
  for each row execute function private.audit_row();

-- ---------------------------------------------------------------------------------------------------------
create table public.ops_actions (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools (id) on delete restrict,
  actor_id uuid,
  kind text not null check (kind in ('chaos', 'ops')),
  action text not null check (length(trim(action)) > 0),
  -- The family, job or webhook event acted on, if any.
  target_id uuid,
  params jsonb not null default '{}'::jsonb check (jsonb_typeof(params) = 'object'),
  created_at timestamptz not null default now()
);

create index ops_actions_school_created_idx on public.ops_actions (school_id, created_at desc);

create trigger ops_actions_append_only before update or delete on public.ops_actions
  for each row execute function private.forbid_mutation();
create trigger ops_actions_audit after insert on public.ops_actions
  for each row execute function private.audit_row();

-- ---------------------------------------------------------------------------------------------------------
-- Monitor throughput chart: jobs of a school finished in the last minutes.
create index jobs_school_finished_idx on public.jobs (school_id, finished_at desc) where finished_at is not null;

-- ---------------------------------------------------------------------------------------------------------
-- RLS: staff of the school read both tables. Nobody writes through the Data API: the chaos and retry routes check
-- the role (admin for chaos), then write as the server role.
alter table public.chaos_flags enable row level security;
alter table public.ops_actions enable row level security;

create policy chaos_flags_select_staff on public.chaos_flags
  for select to authenticated
  using (private.is_staff(school_id));

create policy ops_actions_select_staff on public.ops_actions
  for select to authenticated
  using (private.is_staff(school_id));

revoke all on public.chaos_flags, public.ops_actions from anon, authenticated;
grant select on public.chaos_flags, public.ops_actions to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Realtime for the Monitor timeline. postgres_changes applies the SELECT policies, so staff only receive their own
-- school's rows (journal_entries and invoices are staff-readable per school since 0005/0006).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime
      add table public.journal_entries, public.invoices, public.chaos_flags, public.ops_actions;
  end if;
end;
$$;
