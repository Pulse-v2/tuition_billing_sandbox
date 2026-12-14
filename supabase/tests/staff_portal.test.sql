-- Phase 6: family_list view (search + keyset pagination source) — RLS through security_invoker, indexes.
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
  (select id from public.schools where name = 'Maple Grove Academy') as maple,
  (select id from public.schools where name = 'Riverside Montessori') as river,
  (select id from public.families where id = md5('family:maple:1')::uuid) as anderson;
grant select on t to authenticated, anon;

-- ---- schema
select has_view('public', 'family_list', 'family_list view exists');
select ok(
  (select 'security_invoker=true' = any(reloptions) from pg_class where oid = 'public.family_list'::regclass),
  'family_list runs with the caller''s rights (RLS applies)');
select ok(exists (select 1 from pg_extension where extname = 'pg_trgm'), 'pg_trgm is installed');
select has_index('public', 'families', 'families_name_trgm_idx', 'trigram index on family name');
select has_index('public', 'families', 'families_email_trgm_idx', 'trigram index on billing email');
select has_index('public', 'students', 'students_full_name_trgm_idx', 'trigram index on student full name');
select has_index('public', 'families', 'families_school_name_id_idx', 'keyset index (school, name, id)');

-- ---- balances agree with the ledger view (as the service role)
select is(
  (select count(*) from public.family_list fl join public.family_balances b on b.family_id = fl.id
   where fl.balance_cents <> b.balance_cents),
  0::bigint, 'family_list balance equals family_balances for every family');

-- ---- RLS: staff see their school only
select pg_temp.login_as('accountant@maple.test');
select is((select count(*) from public.family_list where school_id = (select river from t)), 0::bigint,
  'Maple accountant sees no Riverside families');
select ok((select count(*) > 0 from public.family_list where school_id = (select maple from t)),
  'Maple accountant sees Maple families');
reset role;

-- ---- RLS: a parent sees only their own family
select pg_temp.login_as('parent1@maple.test');
select results_eq(
  'select id from public.family_list',
  'select anderson from t',
  'parent1 sees exactly their own family');
reset role;

-- ---- anon: no access at all
set local role anon;
select throws_ok('select 1 from public.family_list', '42501', null, 'anon cannot read family_list');
reset role;

-- ---- the browser cannot write through the view
select pg_temp.login_as('admin@maple.test');
select throws_ok(
  $$ update public.family_list set name = 'Hacked' where id = (select anderson from t) $$,
  '42501', null, 'family_list is read-only for signed-in users');
reset role;

select * from finish();
rollback;
