-- Phase 5: chaos flags and the ops-action log — constraints, append-only, audit, RLS, Realtime.
-- Fixture rows live only inside this transaction.
begin;
select plan(25);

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
  'pgtap_' || replace(gen_random_uuid()::text, '-', '') as tag;
grant select on t to authenticated, anon;

-- Start from no flags in the seeded schools (a demo may have left some; this is rolled back).
delete from public.chaos_flags where school_id in (select maple from t union all select river from t);

insert into public.chaos_flags (school_id, key, params)
select maple, 'delay_webhooks', '{"seconds": 20}'::jsonb from t
union all select river, 'kill_next_charge', '{}'::jsonb from t;

insert into public.ops_actions (school_id, kind, action, params)
select maple, 'chaos', 'delay_webhooks', jsonb_build_object('tag', tag) from t
union all select river, 'ops', 'retry_job', jsonb_build_object('tag', tag) from t;

-- ---- schema and constraints
select has_table('public', 'chaos_flags', 'chaos_flags table exists');
select has_table('public', 'ops_actions', 'ops_actions table exists');
select col_is_unique('public', 'chaos_flags', array['school_id', 'key'], 'one flag per school and key');
select throws_ok(
  $$ insert into public.chaos_flags (school_id, key) select maple, 'drop_database' from t $$,
  '23514', null, 'unknown chaos flag keys are rejected');
select throws_ok(
  $$ insert into public.chaos_flags (school_id, key) select maple, 'delay_webhooks' from t $$,
  '23505', null, 'a second row for the same flag is rejected');
select throws_ok(
  $$ insert into public.chaos_flags (school_id, key, params) select river, 'email_outage', '[1]' from t $$,
  '23514', null, 'flag params must be a JSON object');
select throws_ok(
  $$ insert into public.ops_actions (school_id, kind, action) select maple, 'sabotage', 'x' from t $$,
  '23514', null, 'ops action kind is chaos or ops');

-- ---- append-only ops log
select throws_ok(
  $$ update public.ops_actions set action = 'edited' where params ->> 'tag' = (select tag from t) $$,
  'P0001', null, 'ops_actions rows cannot be updated');
select throws_ok(
  $$ delete from public.ops_actions where params ->> 'tag' = (select tag from t) $$,
  'P0001', null, 'ops_actions rows cannot be deleted');

-- ---- audit
select is(
  (select count(*) from public.audit_log a join public.ops_actions o on o.id = a.entity_id
   where a.entity = 'ops_actions' and o.params ->> 'tag' = (select tag from t)),
  2::bigint, 'every ops action has an audit row');
select is(
  (select count(*) from public.audit_log a join public.chaos_flags f on f.id = a.entity_id
   where a.entity = 'chaos_flags' and a.action = 'insert'
     and f.school_id in (select maple from t union all select river from t)),
  2::bigint, 'setting a flag is audited');

-- ---- Realtime
select ok(
  (select count(*) = 4 from pg_publication_tables
   where pubname = 'supabase_realtime' and schemaname = 'public'
     and tablename in ('journal_entries', 'invoices', 'chaos_flags', 'ops_actions')),
  'the Monitor''s new sources are in the supabase_realtime publication');

-- ---- admin of Maple
select pg_temp.login_as('admin@maple.test');
select is((select count(*) from public.chaos_flags), 1::bigint, 'Maple admin sees only Maple''s flag');
select is((select key from public.chaos_flags), 'delay_webhooks', '…the delay flag');
select is((select count(*) from public.ops_actions where params ->> 'tag' = (select tag from t)),
  1::bigint, 'Maple admin sees only Maple''s ops action');
select throws_ok(
  $$ insert into public.chaos_flags (school_id, key) select maple, 'email_outage' from t $$,
  '42501', null, 'not even an admin writes flags from the browser (the API route does, after its role check)');
select throws_ok(
  $$ delete from public.chaos_flags $$, '42501', null, 'admins cannot delete flags directly');
select throws_ok(
  $$ insert into public.ops_actions (school_id, kind, action) select maple, 'ops', 'forged' from t $$,
  '42501', null, 'admins cannot forge ops actions');
reset role;

-- ---- accountant of Riverside
select pg_temp.login_as('accountant@riverside.test');
select is((select key from public.chaos_flags), 'kill_next_charge', 'Riverside staff see Riverside''s flag');
select is((select count(*) from public.ops_actions where params ->> 'tag' = (select tag from t)),
  1::bigint, 'Riverside staff see Riverside''s ops action');
reset role;

-- ---- parent
select pg_temp.login_as('parent1@maple.test');
select is((select count(*) from public.chaos_flags), 0::bigint, 'parents see no chaos flags');
select is((select count(*) from public.ops_actions), 0::bigint, 'parents see no ops actions');
reset role;

-- ---- anon
set local role anon;
select throws_ok($$ select * from public.chaos_flags $$, '42501', null, 'anon cannot read chaos flags');
select throws_ok($$ select * from public.ops_actions $$, '42501', null, 'anon cannot read ops actions');
reset role;

select is((select count(*) from public.ops_actions where action = 'forged'), 0::bigint,
  'no forged ops action was stored');

select * from finish();
rollback;
