-- Audit log records staff changes with before/after and is append-only for everyone.
-- Rows are matched on created_at = now() (this transaction): earlier changes, e.g. pnpm stripe:seed, have rows too.
begin;
select plan(13);

create function pg_temp.login_as(p_email text) returns void language plpgsql as $$
declare v_id uuid;
begin
  select id into strict v_id from auth.users where email = p_email;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_id, 'role', 'authenticated', 'email', p_email)::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

create temp table t as select
  (select id from public.families where name = 'Anderson family') as family_id,
  (select id from public.schools where name = 'Maple Grove Academy') as school_id,
  (select id from auth.users where email = 'accountant@maple.test') as accountant_id;
grant select on t to authenticated;

select pg_temp.login_as('accountant@maple.test');
update public.families set status = 'inactive' where id = (select family_id from t);
reset role;

select is(
  (select count(*) from public.audit_log
   where entity = 'families' and entity_id = (select family_id from t) and created_at = now() and action = 'update'),
  1::bigint, 'one audit row for the family update');

create temp table a as
  select * from public.audit_log
  where entity = 'families' and entity_id = (select family_id from t) and created_at = now() and action = 'update';

select is((select actor_id from a), (select accountant_id from t), 'audit row records the acting user');
select is((select school_id from a), (select school_id from t), 'audit row records the school');
select is((select before ->> 'status' from a), 'active', 'audit row has the before value');
select is((select after ->> 'status' from a), 'inactive', 'audit row has the after value');

-- No-op updates are not audited.
update public.families set name = name where id = (select family_id from t);
select is(
  (select count(*) from public.audit_log where entity = 'families' and entity_id = (select family_id from t) and created_at = now()
     and action = 'update'),
  1::bigint, 'a no-op update writes no audit row');

-- Authenticated users cannot write to audit_log at all.
select pg_temp.login_as('admin@maple.test');
select ok(exists (select 1 from public.audit_log), 'admin can read the audit log');
select throws_ok($$ update public.audit_log set action = 'delete' $$, '42501', null,
  'authenticated cannot UPDATE audit_log');
select throws_ok($$ delete from public.audit_log $$, '42501', null, 'authenticated cannot DELETE audit_log');
select throws_ok(
  $$ insert into public.audit_log (school_id, action, entity, entity_id)
     values ((select school_id from t), 'insert', 'families', gen_random_uuid()) $$,
  '42501', null, 'authenticated cannot INSERT into audit_log directly');
reset role;

-- Even the superuser cannot rewrite history.
select throws_ok($$ update public.audit_log set action = 'delete' $$, 'P0001', null,
  'UPDATE on audit_log is rejected for the superuser');
select throws_ok($$ delete from public.audit_log $$, 'P0001', null,
  'DELETE on audit_log is rejected for the superuser');

-- Inserts are audited too.
insert into public.students (family_id, school_id, first_name, last_name, grade)
values ((select family_id from t), (select school_id from t), 'Audit', 'Probe', '3');
select is(
  (select count(*) from public.audit_log where entity = 'students' and action = 'insert'
     and after ->> 'first_name' = 'Audit'),
  1::bigint, 'an insert writes one audit row with the new values');

select * from finish();
rollback;
