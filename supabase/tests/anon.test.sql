-- Unauthenticated (anon) callers have no access to app tables.
begin;
select plan(4);

set local role anon;
select throws_ok($$ select * from public.families $$, '42501', null, 'anon cannot read families');
select throws_ok($$ select * from public.students $$, '42501', null, 'anon cannot read students');
select throws_ok($$ select * from public.audit_log $$, '42501', null, 'anon cannot read audit_log');
select throws_ok($$ insert into public.schools (name) values ('x') $$, '42501', null, 'anon cannot write schools');

select * from finish();
rollback;
