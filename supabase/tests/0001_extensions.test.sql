begin;
create extension if not exists pgtap with schema extensions;

select plan(1);

select has_extension('pgcrypto', 'pgcrypto extension is installed');

select * from finish();
rollback;
