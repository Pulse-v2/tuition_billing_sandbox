-- Phase 3: Postgres-backed job queue, worker heartbeats, per-school billing day.
--
-- The queue is consumed by apps/worker with `FOR UPDATE SKIP LOCKED` and leases (see packages/db/src/queue.ts).
-- Jobs are enqueued inside the caller's transaction (transactional outbox, CLAUDE.md rule 2).

-- ---------------------------------------------------------------------------------------------------------
alter table public.schools
  add column billing_day smallint not null default 1 check (billing_day between 1 and 28);

comment on column public.schools.billing_day is
  'Day of the month (school timezone) from which the scheduler enqueues billing.run for the current period.';

-- ---------------------------------------------------------------------------------------------------------
create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  -- Null for system-wide jobs; staff only see jobs of their own school.
  school_id uuid references public.schools (id) on delete cascade,
  type text not null check (length(trim(type)) > 0),
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  status text not null default 'queued'
    check (status in ('queued', 'running', 'succeeded', 'failed', 'dead')),
  -- Lower runs first.
  priority integer not null default 100,
  run_at timestamptz not null default now(),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 5 check (max_attempts >= 1),
  idempotency_key text unique check (idempotency_key is null or length(trim(idempotency_key)) > 0),
  locked_by text,
  locked_until timestamptz,
  last_error text,
  result jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz,
  constraint jobs_running_has_lease
    check (status <> 'running' or (locked_by is not null and locked_until is not null)),
  constraint jobs_finished_has_time
    check (status not in ('succeeded', 'failed', 'dead') or finished_at is not null)
);

comment on table public.jobs is
  'Job queue. failed = permanent failure (no retry); dead = retries exhausted.';

create index jobs_status_run_at_priority_idx on public.jobs (status, run_at, priority);
-- claim(): ready queued jobs in priority order.
create index jobs_queued_idx on public.jobs (priority, run_at) where status = 'queued';
-- claim()/reapExpired(): running jobs whose lease ran out.
create index jobs_running_lease_idx on public.jobs (locked_until) where status = 'running';
-- Monitor: latest jobs of a school.
create index jobs_school_created_idx on public.jobs (school_id, created_at desc);

create trigger jobs_set_updated_at before update on public.jobs
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------------------------------------
create table public.worker_heartbeats (
  worker_id text primary key check (length(trim(worker_id)) > 0),
  started_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  version text not null default '0.0.0',
  jobs_processed bigint not null default 0 check (jobs_processed >= 0),
  -- Set on graceful shutdown; null while running (or after a crash).
  stopped_at timestamptz
);

-- ---------------------------------------------------------------------------------------------------------
-- RLS: staff read their school's jobs; any staff member reads heartbeats (a worker serves every school).
-- Nobody writes through RLS: route handlers check the role, then write as the server role.
create or replace function private.is_any_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships
    where profile_id = (select auth.uid()) and role in ('admin', 'accountant')
  );
$$;

revoke all on function private.is_any_staff() from public;
grant execute on function private.is_any_staff() to authenticated, service_role;

alter table public.jobs enable row level security;
alter table public.worker_heartbeats enable row level security;

create policy jobs_select_staff on public.jobs
  for select to authenticated
  using (school_id is not null and private.is_staff(school_id));

create policy worker_heartbeats_select_staff on public.worker_heartbeats
  for select to authenticated
  using (private.is_any_staff());

revoke all on public.jobs, public.worker_heartbeats from anon, authenticated;
grant select on public.jobs, public.worker_heartbeats to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Realtime: postgres_changes respects the SELECT policies above.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.jobs, public.worker_heartbeats;
  end if;
end;
$$;
