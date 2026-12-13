-- Schema shape: tables, money column types, cross-school composite FKs, unique constraints, RLS coverage.
begin;
select plan(31);

-- Tables
select has_table('public', 'schools', 'schools exists');
select has_table('public', 'profiles', 'profiles exists');
select has_table('public', 'memberships', 'memberships exists');
select has_table('public', 'families', 'families exists');
select has_table('public', 'guardians', 'guardians exists');
select has_table('public', 'students', 'students exists');
select has_table('public', 'fee_plans', 'fee_plans exists');
select has_table('public', 'enrollments', 'enrollments exists');
select has_table('public', 'discounts', 'discounts exists');
select has_table('public', 'family_discounts', 'family_discounts exists');
select has_table('public', 'student_discounts', 'student_discounts exists');
select has_table('public', 'audit_log', 'audit_log exists');

-- Money is integer cents / basis points, never numeric or float
select col_type_is('public', 'fee_plans', 'amount_cents', 'bigint', 'fee_plans.amount_cents is bigint');
select col_type_is('public', 'discounts', 'value', 'bigint', 'discounts.value is bigint');
select is_empty(
  $$ select table_name || '.' || column_name from information_schema.columns
     where table_schema = 'public' and data_type in ('real', 'double precision', 'numeric', 'money') $$,
  'no float/numeric/money columns in public'
);

-- Composite FKs keep children in the same school as their parent
select fk_ok('public', 'memberships', array['family_id', 'school_id'], 'public', 'families', array['id', 'school_id'],
  'memberships.family_id is in the same school');
select fk_ok('public', 'guardians', array['family_id', 'school_id'], 'public', 'families', array['id', 'school_id'],
  'guardians.family_id is in the same school');
select fk_ok('public', 'students', array['family_id', 'school_id'], 'public', 'families', array['id', 'school_id'],
  'students.family_id is in the same school');
select fk_ok('public', 'enrollments', array['student_id', 'school_id'], 'public', 'students', array['id', 'school_id'],
  'enrollments.student_id is in the same school');
select fk_ok('public', 'enrollments', array['fee_plan_id', 'school_id'], 'public', 'fee_plans', array['id', 'school_id'],
  'enrollments.fee_plan_id is in the same school');
select fk_ok('public', 'family_discounts', array['discount_id', 'school_id'], 'public', 'discounts', array['id', 'school_id'],
  'family_discounts.discount_id is in the same school');
select fk_ok('public', 'student_discounts', array['student_id', 'school_id'], 'public', 'students', array['id', 'school_id'],
  'student_discounts.student_id is in the same school');
select fk_ok('public', 'profiles', 'id', 'auth', 'users', 'id', 'profiles.id references auth.users');

-- Unique constraints
select col_is_unique('public', 'memberships', array['profile_id', 'school_id'], 'one membership per profile per school');
select col_is_unique('public', 'families', 'stripe_customer_id', 'stripe_customer_id is unique');
select col_is_unique('public', 'fee_plans', array['school_id', 'name'], 'fee plan names unique per school');
select col_is_unique('public', 'family_discounts', array['family_id', 'discount_id'], 'family discount linked once');
select col_is_unique('public', 'student_discounts', array['student_id', 'discount_id'], 'student discount linked once');
select index_is_unique('public', 'guardians', 'guardians_one_primary_per_family', 'one primary guardian per family');

-- RLS on every table; helpers not exposed through the Data API schema
select is_empty(
  $$ select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity $$,
  'every public table has RLS enabled'
);
select has_function('private', 'is_staff', array['uuid'], 'private.is_staff(uuid) exists');

select * from finish();
rollback;
