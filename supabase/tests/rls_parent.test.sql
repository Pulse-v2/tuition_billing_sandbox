-- A parent sees only their own family, its students and guardians; can edit only their own contact fields.
begin;
select plan(19);

create function pg_temp.login_as(p_email text) returns void language plpgsql as $$
declare v_id uuid;
begin
  select id into strict v_id from auth.users where email = p_email;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_id, 'role', 'authenticated', 'email', p_email)::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

-- Read before RLS applies: integration-test fixture schools may hold inactive families of their own.
create temp table before as select (select count(*) from public.families where status = 'inactive') as inactive;
grant select on before to authenticated;

-- parent2@maple.test: Brooks family, 2 children, 2 guardians (one with a login).
select pg_temp.login_as('parent2@maple.test');

select results_eq($$ select name from public.families $$, $$ values ('Brooks family'::text) $$,
  'parent sees exactly their own family');
select is((select count(*) from public.students), 2::bigint, 'parent sees their 2 students');
select is((select count(*) from public.students where last_name <> 'Brooks'), 0::bigint,
  'parent sees no students of other families');
select is((select count(*) from public.guardians), 2::bigint, 'parent sees the 2 guardians of their family');
select is_empty($$ select 1 from public.families where name = 'Anderson family' $$,
  'parent sees 0 rows of another family in the same school');
select is_empty($$ select 1 from public.families where name = 'Jensen family' $$,
  'parent sees 0 rows of a family in another school');
select results_eq($$ select name from public.schools $$, $$ values ('Maple Grove Academy'::text) $$,
  'parent sees only their own school');
select is((select count(*) from public.memberships), 1::bigint, 'parent sees only their own membership');
select is_empty($$ select 1 from public.fee_plans $$, 'parent cannot read fee_plans');
select is_empty($$ select 1 from public.discounts $$, 'parent cannot read discounts');
select is_empty($$ select 1 from public.enrollments $$, 'parent cannot read enrollments');
select is_empty($$ select 1 from public.audit_log $$, 'parent cannot read audit_log');

-- Writes
select throws_ok(
  $$ insert into public.students (family_id, school_id, first_name, last_name, grade)
     select id, school_id, 'New', 'Kid', '1' from public.families $$,
  '42501', null, 'parent cannot insert students');

select lives_ok(
  $$ update public.guardians set phone = '+15550009999' where profile_id = auth.uid() $$,
  'parent can update phone on their own guardian row');
select is((select phone from public.guardians where profile_id = auth.uid()), '+15550009999',
  'phone change is visible');
select throws_ok(
  $$ update public.guardians set name = 'Someone Else' where profile_id = auth.uid() $$,
  '42501', null, 'parent cannot change non-contact fields (name) of their guardian row');

-- RLS filters these to 0 rows (no update policy for parents on families; not their guardian row).
update public.families set status = 'inactive';
update public.guardians set phone = '+15550008888' where profile_id is null;

reset role;
select is((select count(*) from public.families where status = 'inactive'), (select inactive from before),
  'parent update of families.status changed nothing');
select is((select count(*) from public.guardians where phone = '+15550008888'), 0::bigint,
  'parent cannot update the other guardian of their family');
select is((select g.name from public.guardians g join public.families f on f.id = g.family_id
           where f.name = 'Brooks family' and g.is_primary), 'Liam Brooks'::text,
  'guardian name is unchanged');

select * from finish();
rollback;
