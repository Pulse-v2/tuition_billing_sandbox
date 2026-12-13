-- Ledger invariants enforced by the database itself, plus who can read invoices and balances.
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
  (select id from public.families where name = 'Brooks family') as brooks,
  (select id from public.families where name = 'Carter family') as carter,
  (select id from public.families where name = 'Jensen family') as jensen;
grant select on t to authenticated;

-- Accounts used below (they may already exist if billing has run on this database).
insert into public.ledger_accounts (school_id, code)
select s, c from (select maple as s from t union all select river from t) schools,
  unnest(array['tuition_revenue', 'adjustments']) c
on conflict on constraint ledger_accounts_one_per_code do nothing;
insert into public.ledger_accounts (school_id, family_id, code)
select school_id, id, 'accounts_receivable' from public.families
where id in ((select brooks from t), (select carter from t), (select jensen from t))
on conflict on constraint ledger_accounts_one_per_code do nothing;

-- Brooks' balance before this test posts anything (earlier billing runs may have charged them).
create temp table b0 as select balance_cents as before from public.family_balances
where family_id = (select brooks from t);
grant select on b0 to authenticated;

create function pg_temp.acct(p_school uuid, p_code text, p_family uuid default null) returns uuid
language sql as $$
  select id from public.ledger_accounts
  where school_id = p_school and code = p_code and family_id is not distinct from p_family
$$;

-- Write an entry with the given line amounts (against AR / revenue alternately), then force the deferred check.
create function pg_temp.post(p_key text, p_amounts bigint[]) returns void language plpgsql as $$
declare
  v_entry uuid;
  v_maple uuid := (select maple from t);
  v_brooks uuid := (select brooks from t);
  i int;
begin
  insert into public.journal_entries (school_id, kind, idempotency_key)
  values (v_maple, 'adjustment', p_key) returning id into v_entry;
  for i in 1 .. coalesce(array_length(p_amounts, 1), 0) loop
    insert into public.journal_lines (entry_id, school_id, account_id, amount_cents)
    values (
      v_entry, v_maple,
      case when i % 2 = 1 then pg_temp.acct(v_maple, 'accounts_receivable', v_brooks)
           else pg_temp.acct(v_maple, 'tuition_revenue') end,
      p_amounts[i]
    );
  end loop;
  set constraints all immediate;
  set constraints all deferred;
end $$;

-- ---- balance rule (deferred constraint trigger)
select lives_ok($$ select pg_temp.post('t:balanced', array[1000, -1000]) $$, 'a balanced entry commits');
select throws_ok($$ select pg_temp.post('t:unbalanced', array[1000, -999]) $$, '23514', null,
  'an unbalanced entry is rejected');
select throws_ok($$ select pg_temp.post('t:one-line', array[1000]) $$, '23514', null,
  'an entry with a single line is rejected');
select throws_ok($$ select pg_temp.post('t:empty', array[]::bigint[]) $$, '23514', null,
  'an entry with no lines is rejected');
select throws_ok($$ select pg_temp.post('t:balanced', array[5, -5]) $$, '23505', null,
  'idempotency keys are unique');
select throws_ok(
  $$ insert into public.journal_lines (entry_id, school_id, account_id, amount_cents)
     select e.id, e.school_id, pg_temp.acct(e.school_id, 'tuition_revenue'), 0
     from public.journal_entries e where e.idempotency_key = 't:balanced' $$,
  '23514', null, 'zero-amount lines are rejected');

-- A line cannot post to another school's account.
select throws_ok(
  $$ insert into public.journal_lines (entry_id, school_id, account_id, amount_cents)
     select e.id, e.school_id, pg_temp.acct((select river from t), 'tuition_revenue'), 10
     from public.journal_entries e where e.idempotency_key = 't:balanced' $$,
  '23503', null, 'a line cannot use an account of another school');

-- ---- append-only for everyone
select throws_ok($$ update public.journal_lines set amount_cents = 1 $$, 'P0001', null,
  'UPDATE on journal_lines is rejected (superuser)');
select throws_ok($$ delete from public.journal_lines $$, 'P0001', null,
  'DELETE on journal_lines is rejected (superuser)');
select throws_ok($$ update public.journal_entries set memo = 'x' $$, 'P0001', null,
  'UPDATE on journal_entries is rejected (superuser)');
select throws_ok($$ delete from public.journal_entries $$, 'P0001', null,
  'DELETE on journal_entries is rejected (superuser)');

-- ---- schema
select col_type_is('public', 'journal_lines', 'amount_cents', 'bigint', 'journal_lines.amount_cents is bigint');
select col_type_is('public', 'invoices', 'total_cents', 'bigint', 'invoices.total_cents is bigint');
select col_type_is('public', 'invoice_lines', 'amount_cents', 'bigint', 'invoice_lines.amount_cents is bigint');
select col_type_is('public', 'adjustments', 'amount_cents', 'bigint', 'adjustments.amount_cents is bigint');
select col_is_unique('public', 'invoices', array['family_id', 'period'], 'one invoice per family per period');
select col_is_unique('public', 'journal_entries', 'idempotency_key', 'journal idempotency key is unique');

-- ---- visibility. Invoices for Brooks (Maple) and Jensen (Riverside).
-- A period no billing run uses, so these never collide with real invoices.
insert into public.invoices (school_id, family_id, period, subtotal_cents, discount_cents, total_cents, due_date)
select school_id, id, '1999-01', 1000, 0, 1000, '1999-01-15' from public.families
where id in ((select brooks from t), (select carter from t), (select jensen from t));

select pg_temp.login_as('parent2@maple.test'); -- Brooks
select ok((select count(*) from public.invoices where period = '1999-01') = 1
  and not exists (select 1 from public.invoices where family_id <> (select brooks from t)),
  'parent sees only their own family''s invoices');
select results_eq($$ select family_id from public.family_balances $$, $$ select brooks from t $$,
  'parent sees only their own balance');
select is((select balance_cents from public.family_balances), (select before from b0) + 1000,
  'parent balance reflects their AR lines (+1000 from the balanced test entry)');
select is_empty($$ select 1 from public.journal_entries $$, 'parent cannot read journal entries');
select throws_ok(
  $$ insert into public.adjustments (school_id, family_id, amount_cents, reason)
     values ((select maple from t), (select brooks from t), -100, 'self-service credit') $$,
  '42501', null, 'parent cannot write adjustments');

reset role;
select pg_temp.login_as('accountant@maple.test');
select is((select count(*) from public.invoices where school_id = (select river from t)), 0::bigint,
  'accountant sees no invoices of another school');
select throws_ok(
  $$ insert into public.invoices (school_id, family_id, period, subtotal_cents, discount_cents, total_cents, due_date)
     values ((select maple from t), (select brooks from t), '2030-02', 1, 0, 1, '2030-02-15') $$,
  '42501', null, 'staff cannot write invoices directly through the Data API');

reset role;
select * from finish();
rollback;
