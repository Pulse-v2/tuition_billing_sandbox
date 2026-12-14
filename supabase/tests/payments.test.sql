-- Phase 4: payments and the Stripe webhook inbox — constraints, RLS, Realtime.
-- Fixture rows (one invoice + payment + event per seeded school) live only inside this transaction.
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
  (select id from public.families where name = 'Anderson family') as anderson,  -- parent1@maple.test
  (select id from public.families where name = 'Brooks family') as brooks,      -- parent2@maple.test
  (select id from public.families where name = 'Jensen family') as jensen,      -- parent1@riverside.test
  gen_random_uuid() as inv_anderson,
  gen_random_uuid() as inv_brooks,
  gen_random_uuid() as inv_jensen,
  'pgtap_' || replace(gen_random_uuid()::text, '-', '') as tag;
grant select on t to authenticated, anon;

insert into public.invoices (id, school_id, family_id, period, subtotal_cents, discount_cents, total_cents, due_date)
select inv_anderson, maple, anderson, '1998-01', 1000, 0, 1000, '1998-01-15'::date from t
union all select inv_brooks, maple, brooks, '1998-01', 1000, 0, 1000, '1998-01-15' from t
union all select inv_jensen, river, jensen, '1998-01', 1000, 0, 1000, '1998-01-15' from t;

insert into public.payments (school_id, invoice_id, family_id, amount_cents, stripe_payment_intent_id, attempt_no)
select maple, inv_anderson, anderson, 1000, 'pi_a_' || tag, 1 from t
union all select maple, inv_brooks, brooks, 1000, 'pi_b_' || tag, 1 from t
union all select river, inv_jensen, jensen, 1000, 'pi_j_' || tag, 1 from t;

insert into public.webhook_events (stripe_event_id, type, school_id, payload)
select 'evt_m_' || tag, 'payment_intent.succeeded', maple, '{}'::jsonb from t
union all select 'evt_r_' || tag, 'payment_intent.succeeded', river, '{}'::jsonb from t
union all select 'evt_x_' || tag, 'customer.created', null, '{}'::jsonb from t;

-- ---- schema and constraints
select has_table('public', 'payments', 'payments table exists');
select has_table('public', 'webhook_events', 'webhook_events table exists');
select col_type_is('public', 'payments', 'amount_cents', 'bigint', 'payments.amount_cents is bigint');
select col_is_unique('public', 'payments', 'stripe_payment_intent_id', 'one row per PaymentIntent');
select col_is_unique('public', 'payments', array['invoice_id', 'attempt_no'], 'one payment per invoice attempt');
select col_is_unique('public', 'webhook_events', 'stripe_event_id', 'one inbox row per Stripe event');
select has_column('public', 'families', 'default_payment_method_id', 'families.default_payment_method_id exists');

select throws_ok(
  $$ insert into public.payments (school_id, invoice_id, family_id, amount_cents, stripe_payment_intent_id, attempt_no)
     select maple, inv_anderson, anderson, 1000, 'pi_other_' || tag, 1 from t $$,
  '23505', null, 'a second payment for the same attempt is rejected');
select throws_ok(
  $$ insert into public.payments (school_id, invoice_id, family_id, amount_cents, stripe_payment_intent_id, attempt_no)
     select river, inv_anderson, anderson, 1000, 'pi_x_' || tag, 2 from t $$,
  '23503', null, 'a payment cannot point at another school''s invoice');
select throws_ok(
  $$ update public.payments set status = 'succeeded' where stripe_payment_intent_id = (select 'pi_a_' || tag from t) $$,
  '23514', null, 'a succeeded payment must reference its ledger entry');
select throws_ok(
  $$ insert into public.webhook_events (stripe_event_id, type, payload) select 'evt_m_' || tag, 'x', '{}' from t $$,
  '23505', null, 'a redelivered event id cannot create a second inbox row');

select ok(
  exists (select 1 from pg_publication_tables
          where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'webhook_events'),
  'webhook_events is in the supabase_realtime publication');

-- ---- accountant of Maple
select pg_temp.login_as('accountant@maple.test');
select is((select count(*) from public.payments where stripe_payment_intent_id like '%' || (select tag from t)),
  2::bigint, 'accountant sees their school''s 2 payments');
select is((select count(*) from public.webhook_events where stripe_event_id like '%' || (select tag from t)),
  1::bigint, 'accountant sees only their school''s webhook event (not other schools'' or unattributed ones)');
select throws_ok(
  $$ update public.payments set failure_code = 'x' $$, '42501', null, 'staff cannot update payments directly');
select throws_ok(
  $$ insert into public.webhook_events (stripe_event_id, type, payload) values ('evt_forged', 'x', '{}') $$,
  '42501', null, 'staff cannot insert webhook events');
reset role;

-- ---- Riverside admin
select pg_temp.login_as('admin@riverside.test');
select is((select count(*) from public.payments where stripe_payment_intent_id like '%' || (select tag from t)),
  1::bigint, 'Riverside admin sees only Riverside''s payment');
reset role;

-- ---- parent of the Anderson family
select pg_temp.login_as('parent1@maple.test');
select is((select count(*) from public.payments where stripe_payment_intent_id like '%' || (select tag from t)),
  1::bigint, 'a parent sees only their own family''s payment');
select is((select family_id from public.payments where stripe_payment_intent_id like '%' || (select tag from t)),
  (select anderson from t), '…and it is their family''s');
select is((select count(*) from public.webhook_events), 0::bigint, 'parents see no webhook events');
select throws_ok(
  $$ delete from public.payments $$, '42501', null, 'parents cannot delete payments');
reset role;

-- ---- anon
set local role anon;
select throws_ok($$ select * from public.payments $$, '42501', null, 'anon cannot read payments');
select throws_ok($$ select * from public.webhook_events $$, '42501', null, 'anon cannot read webhook events');
reset role;

select is((select count(*) from public.webhook_events where stripe_event_id = 'evt_forged'), 0::bigint,
  'no forged event was stored');

select * from finish();
rollback;
