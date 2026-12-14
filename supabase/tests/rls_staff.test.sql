-- Staff see everything in their own school and nothing in another; writes follow the role matrix.
begin;
select plan(23);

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
  (select id from public.families where name = 'Anderson family') as maple_family,
  (select id from public.families where name = 'Jensen family') as river_family,
  (select id from public.discounts where name = 'Sibling discount'
     and school_id = (select id from public.schools where name = 'Maple Grove Academy')) as maple_sibling;
-- Expected counts, read before RLS applies: the demo and the e2e suite add students and fee plans to the seeded
-- schools, so the seed's literal counts (14 students, 3 plans) are not stable.
alter table t add column maple_students bigint, add column maple_plans bigint, add column river_plans bigint;
update t set
  maple_students = (select count(*) from public.students where school_id = t.maple),
  maple_plans = (select count(*) from public.fee_plans where school_id = t.maple),
  river_plans = (select count(*) from public.fee_plans where school_id = t.river);
grant select on t to authenticated;

-- ---- accountant@maple.test
select pg_temp.login_as('accountant@maple.test');

select is((select count(*) from public.families), 9::bigint, 'accountant sees all 9 families of their school');
select is((select count(*) from public.students), (select maple_students from t),
  'accountant sees all students of their school');
select is((select count(*) from public.fee_plans), (select maple_plans from t),
  'accountant sees their school''s fee plans');
select is((select count(*) from public.families where school_id = (select river from t)), 0::bigint,
  'accountant sees 0 families of another school');
select is((select count(*) from public.students where school_id = (select river from t)), 0::bigint,
  'accountant sees 0 students of another school');
select is((select count(*) from public.guardians where school_id = (select river from t)), 0::bigint,
  'accountant sees 0 guardians of another school');
select is((select count(*) from public.fee_plans where school_id = (select river from t)), 0::bigint,
  'accountant sees 0 fee plans of another school');
select is((select count(*) from public.audit_log where school_id = (select river from t)), 0::bigint,
  'accountant sees 0 audit rows of another school');
select is((select count(*) from public.profiles where email like '%@riverside.test'), 0::bigint,
  'accountant sees 0 profiles of another school');
select is((select count(*) from public.profiles where email like '%@maple.test'), 11::bigint,
  'accountant sees profiles of members of their school');

update public.families set status = 'inactive' where id = (select maple_family from t);
select is((select status from public.families where id = (select maple_family from t)), 'inactive',
  'accountant can update families.status');

update public.families set status = 'inactive' where id = (select river_family from t);

select throws_ok(
  $$ insert into public.fee_plans (school_id, name, amount_cents) values ((select maple from t), 'Acct plan', 1000) $$,
  '42501', null, 'accountant cannot create fee plans');
select throws_ok(
  $$ insert into public.students (family_id, school_id, first_name, last_name, grade)
     values ((select maple_family from t), (select maple from t), 'New', 'Kid', '1') $$,
  '42501', null, 'accountant cannot add students (admin only)');
select lives_ok(
  $$ insert into public.family_discounts (school_id, family_id, discount_id)
     values ((select maple from t), (select maple_family from t), (select maple_sibling from t)) $$,
  'accountant can link a discount to a family');
select throws_ok(
  $$ insert into public.families (school_id, name, billing_email) values ((select river from t), 'Intruder', 'x@x.test') $$,
  '42501', null, 'accountant cannot create a family in another school');

-- ---- admin@maple.test
reset role;
select pg_temp.login_as('admin@maple.test');

select lives_ok(
  $$ insert into public.fee_plans (school_id, name, amount_cents) values ((select maple from t), 'Admin plan', 99000) $$,
  'admin can create a fee plan in their school');
select throws_ok(
  $$ insert into public.fee_plans (school_id, name, amount_cents) values ((select river from t), 'Foreign plan', 1000) $$,
  '42501', null, 'admin cannot create a fee plan in another school');
select lives_ok(
  $$ insert into public.students (family_id, school_id, first_name, last_name, grade)
     values ((select maple_family from t), (select maple from t), 'New', 'Anderson', '2') $$,
  'admin can add a student');
select is((select count(*) from public.students where school_id = (select river from t)), 0::bigint,
  'admin sees 0 students of another school');

update public.families set name = 'Hijacked' where id = (select river_family from t);
delete from public.fee_plans where school_id = (select river from t);

reset role;
select is((select status from public.families where id = (select river_family from t)), 'active',
  'accountant update of another school''s family changed nothing');
select is((select name from public.families where id = (select river_family from t)), 'Jensen family',
  'admin update of another school''s family changed nothing');
select is((select count(*) from public.fee_plans where school_id = (select river from t)), (select river_plans from t),
  'admin delete in another school removed nothing');

-- Composite FK: a row cannot point at another school's family even when written by service code.
select throws_ok(
  $$ insert into public.students (family_id, school_id, first_name, last_name, grade)
     values ((select river_family from t), (select maple from t), 'Cross', 'School', '1') $$,
  '23503', null, 'composite FK rejects a student whose family belongs to another school');

select * from finish();
rollback;
