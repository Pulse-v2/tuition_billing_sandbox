-- Phase 8: the demo seed and its nightly reset. Everything runs inside this transaction and is rolled back.
begin;
select plan(19);

create temp table t as select
  md5('school:maple')::uuid as maple,
  md5('family:maple:2')::uuid as brooks,
  md5('user:admin@maple.test')::uuid as admin,
  gen_random_uuid() as keep_job,
  gen_random_uuid() as other_job;

-- What a fresh seed looks like.
create function pg_temp.counts() returns text language sql as $$
  select concat_ws(',',
    (select count(*) from public.schools), (select count(*) from public.families),
    (select count(*) from public.students), (select count(*) from public.guardians),
    (select count(*) from public.memberships), (select count(*) from public.enrollments),
    (select count(*) from public.fee_plans), (select count(*) from public.discounts),
    (select count(*) from public.family_discounts), (select count(*) from public.student_discounts))
$$;

-- ---- functions and grants
select has_function('private', 'seed_demo', array[]::text[], 'private.seed_demo() exists');
select has_function('private', 'demo_reset', array['uuid'], 'private.demo_reset(uuid) exists');
select ok(not has_function_privilege('authenticated', 'private.demo_reset(uuid)', 'execute'),
  'authenticated cannot run demo_reset');
select ok(not has_function_privilege('anon', 'private.demo_reset(uuid)', 'execute'), 'anon cannot run demo_reset');
select ok(not has_function_privilege('authenticated', 'private.seed_demo()', 'execute'),
  'authenticated cannot run seed_demo');
select ok(has_function_privilege('service_role', 'private.demo_reset(uuid)', 'execute'),
  'service_role can run demo_reset');

-- ---- every public table is either wiped by the reset or deliberately kept
select is(
  (select array_agg(c.relname::text order by c.relname)
   from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r'
     and c.relname not in ('schools', 'profiles', 'jobs', 'worker_heartbeats')
     and position('public.' || c.relname || ',' in
       regexp_replace(pg_get_functiondef('private.demo_reset(uuid)'::regprocedure), '\s', '', 'g')
         || ',') = 0
     and position('public.' || c.relname || ';' in
       regexp_replace(pg_get_functiondef('private.demo_reset(uuid)'::regprocedure), '\s', '', 'g')) = 0),
  null,
  'every public table is truncated by demo_reset or on its keep-list');

-- ---- the seed is idempotent
create temp table c0 as select pg_temp.counts() as seeded;
select lives_ok($$ select private.seed_demo() $$, 'seed_demo runs again on a seeded database');
select is(pg_temp.counts(), (select seeded from c0), 'a second seed adds nothing');

-- ---- mess the demo up
update public.schools set name = 'Vandalised', billing_day = 20 where id = (select maple from t);
update auth.users set encrypted_password = 'not-a-hash' where id = (select admin from t);
insert into public.students (family_id, school_id, first_name, last_name, grade)
select brooks, maple, 'Extra', 'Kid', '3' from t;
insert into public.ledger_accounts (school_id, code) select maple, 'tuition_revenue' from t
on conflict on constraint ledger_accounts_one_per_code do nothing;
insert into public.ledger_accounts (school_id, family_id, code) select maple, brooks, 'accounts_receivable' from t
on conflict on constraint ledger_accounts_one_per_code do nothing;
with e as (
  insert into public.journal_entries (school_id, kind, idempotency_key)
  select maple, 'adjustment', 'pgtap:demo-reset' from t returning id, school_id
)
insert into public.journal_lines (entry_id, school_id, account_id, amount_cents)
select e.id, e.school_id, a.id, case when a.code = 'accounts_receivable' then 500 else -500 end
from e join public.ledger_accounts a on a.school_id = e.school_id
  and ((a.code = 'accounts_receivable' and a.family_id = (select brooks from t)) or a.code = 'tuition_revenue');
insert into public.documents
  (school_id, family_id, kind, period, storage_path, version, ledger_line_count, byte_size, sha256, generated_at)
select maple, brooks, 'statement', '2001-01', 'pgtap/demo-reset.pdf', 1, 0, 100, repeat('c', 64), now() from t;
insert into public.jobs (id, type, payload, idempotency_key) select keep_job, 'demo.reset', '{}', 'pgtap:keep' from t;
insert into public.jobs (id, type, payload, idempotency_key, school_id)
select other_job, 'demo.sleep', '{}', 'pgtap:other', maple from t;
set constraints all immediate;
set constraints all deferred;

select isnt(pg_temp.counts(), (select seeded from c0), 'the demo has drifted from the seed');

-- ---- reset
create temp table r as select private.demo_reset((select keep_job from t)) as paths;

select ok((select 'pgtap/demo-reset.pdf' = any(paths) from r), 'demo_reset returns the stored document paths');
-- Exactly the seed's shape (schools are kept and upserted, so their count is left out: test fixtures may add some):
-- families, students, guardians, memberships, enrollments, fee plans, discounts, family/student discounts.
select is(regexp_replace(pg_temp.counts(), '^\d+,', ''), '18,28,26,22,28,6,4,8,2',
  'demo_reset leaves exactly the seeded data');
select is((select name from public.schools where id = (select maple from t)), 'Maple Grove Academy',
  'the school name is restored');
select is((select billing_day::int from public.schools where id = (select maple from t)), 1,
  'the billing day is restored');
select ok((select encrypted_password = extensions.crypt('Password123!', encrypted_password)
           from auth.users where id = (select admin from t)), 'the demo password is restored');
select is((select count(*)::int from public.journal_lines), 0, 'the ledger is empty after a reset');
select is((select count(*)::int from public.documents), 0, 'documents are gone after a reset');
select is((select count(*)::int from public.jobs where id = (select keep_job from t)), 1,
  'the running reset job is kept');
select is((select count(*)::int from public.jobs where id <> (select keep_job from t)), 0,
  'every other job is deleted');

select * from finish();
rollback;
