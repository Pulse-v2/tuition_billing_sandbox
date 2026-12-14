-- Phase 3: job queue tables, RLS and Realtime publication.
-- Inserts fixture jobs for both seeded schools inside the test transaction; counts are scoped to a unique type.
begin;
select plan(24);

create function pg_temp.login_as(p_email text) returns void language plpgsql as $$
declare v_id uuid;
begin
  select id into strict v_id from auth.users where email = p_email;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_id, 'role', 'authenticated', 'email', p_email)::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

create temp table t as select
  (select id from public.schools where name = 'Maple Grove Academy') as maple,
  (select id from public.schools where name = 'Riverside Montessori') as river,
  'pgtap.' || gen_random_uuid()::text as job_type,
  'pgtap-worker-' || gen_random_uuid()::text as worker_id;
grant select on t to authenticated, anon;

-- ---- schema
select has_table('public', 'jobs', 'jobs table exists');
select has_table('public', 'worker_heartbeats', 'worker_heartbeats table exists');
select columns_are('public', 'jobs', array[
  'id', 'school_id', 'type', 'payload', 'status', 'priority', 'run_at', 'attempts', 'max_attempts',
  'idempotency_key', 'locked_by', 'locked_until', 'last_error', 'result', 'created_at', 'updated_at', 'finished_at'
], 'jobs has the planned columns');
select col_is_unique('public', 'jobs', 'idempotency_key', 'jobs.idempotency_key is unique');
select has_index('public', 'jobs', 'jobs_status_run_at_priority_idx', 'index on (status, run_at, priority)');
select has_column('public', 'schools', 'billing_day', 'schools.billing_day exists');

select throws_ok(
  $$ insert into public.jobs (type, status) values ((select job_type from t), 'paused') $$,
  '23514', null, 'unknown job status is rejected');
select throws_ok(
  $$ insert into public.jobs (type, max_attempts) values ((select job_type from t), 0) $$,
  '23514', null, 'max_attempts must be >= 1');
select throws_ok(
  $$ update public.schools set billing_day = 31 where id = (select maple from t) $$,
  '23514', null, 'billing_day must be 1–28');

insert into public.jobs (school_id, type, idempotency_key)
values ((select maple from t), (select job_type from t), (select job_type from t) || ':key');
select throws_ok(
  $$ insert into public.jobs (school_id, type, idempotency_key)
     values ((select maple from t), (select job_type from t), (select job_type from t) || ':key') $$,
  '23505', null, 'duplicate idempotency key is rejected');

insert into public.jobs (school_id, type) values
  ((select maple from t), (select job_type from t)),
  ((select river from t), (select job_type from t)),
  (null, (select job_type from t));
insert into public.worker_heartbeats (worker_id) values ((select worker_id from t));

-- ---- realtime
select ok(
  exists (select 1 from pg_publication_tables
          where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'jobs'),
  'jobs is in the supabase_realtime publication');
select ok(
  exists (select 1 from pg_publication_tables
          where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'worker_heartbeats'),
  'worker_heartbeats is in the supabase_realtime publication');

-- ---- accountant of Maple
select pg_temp.login_as('accountant@maple.test');
select is((select count(*) from public.jobs where type = (select job_type from t)), 2::bigint,
  'accountant sees their school''s 2 jobs');
select is((select count(*) from public.jobs where type = (select job_type from t) and school_id = (select river from t)),
  0::bigint, 'accountant sees no jobs of another school');
select is((select count(*) from public.jobs where type = (select job_type from t) and school_id is null),
  0::bigint, 'accountant sees no system jobs');
select is((select count(*) from public.worker_heartbeats where worker_id = (select worker_id from t)), 1::bigint,
  'staff see worker heartbeats');
select throws_ok(
  $$ insert into public.jobs (school_id, type) values ((select maple from t), 'demo.sleep') $$,
  '42501', null, 'staff cannot insert jobs directly');
select throws_ok(
  $$ update public.jobs set status = 'succeeded' where school_id = (select maple from t) $$,
  '42501', null, 'staff cannot update jobs directly');
select throws_ok(
  $$ delete from public.worker_heartbeats $$,
  '42501', null, 'staff cannot delete heartbeats');
reset role;

-- ---- admin of Riverside
select pg_temp.login_as('admin@riverside.test');
select is((select count(*) from public.jobs where type = (select job_type from t)), 1::bigint,
  'Riverside admin sees only Riverside''s job');
reset role;

-- ---- parent
select pg_temp.login_as('parent1@maple.test');
select is((select count(*) from public.jobs where type = (select job_type from t)), 0::bigint,
  'parents see no jobs');
select is((select count(*) from public.worker_heartbeats), 0::bigint, 'parents see no heartbeats');
reset role;

-- ---- anon
set local role anon;
select throws_ok($$ select * from public.jobs $$, '42501', null, 'anon cannot read jobs');
select throws_ok($$ select * from public.worker_heartbeats $$, '42501', null, 'anon cannot read heartbeats');
reset role;

select * from finish();
rollback;
