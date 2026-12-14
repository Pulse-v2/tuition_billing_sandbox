-- Phase 7: documents, notifications, mailbox — RLS, append-only mailbox, unique keys, private bucket, Realtime.
begin;
select plan(26);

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
  md5('family:maple:1')::uuid as anderson,
  md5('family:maple:2')::uuid as brooks,
  gen_random_uuid() as anderson_doc,
  gen_random_uuid() as brooks_doc,
  gen_random_uuid() as notification;
grant select on t to authenticated, anon;

-- Fixture rows (as the server role; rolled back at the end).
insert into public.documents
  (id, school_id, family_id, kind, period, storage_path, version, ledger_line_count, byte_size, sha256, generated_at)
select anderson_doc, maple, anderson, 'statement', '2001-01', 'pgtap/anderson-2001-01-v1.pdf', 1, 0, 100,
       repeat('a', 64), now() from t
union all
select brooks_doc, maple, brooks, 'statement', '2001-01', 'pgtap/brooks-2001-01-v1.pdf', 1, 0, 100,
       repeat('b', 64), now() from t;
insert into public.notifications
  (id, school_id, family_id, channel, template, to_address, subject, body, idempotency_key)
select notification, maple, anderson, 'email', 'balance_reminder', 'parent1@maple.test', 'Reminder', 'Hello',
       'pgtap:' || notification from t;
insert into public.mailbox (school_id, notification_id, channel, to_address, subject, body, provider_message_id)
select maple, notification, 'email', 'parent1@maple.test', 'Reminder', 'Hello', 'fake-email-pgtap' from t;

-- ---- schema
select has_table('public', 'documents', 'documents table exists');
select has_table('public', 'notifications', 'notifications table exists');
select has_table('public', 'mailbox', 'mailbox table exists');
select ok((select relrowsecurity from pg_class where oid = 'public.documents'::regclass), 'RLS on documents');
select ok((select relrowsecurity from pg_class where oid = 'public.notifications'::regclass), 'RLS on notifications');
select ok((select relrowsecurity from pg_class where oid = 'public.mailbox'::regclass), 'RLS on mailbox');

-- ---- unique keys
select throws_ok(
  $$insert into public.notifications (school_id, family_id, channel, template, to_address, subject, body, idempotency_key)
    select maple, anderson, 'email', 'balance_reminder', 'x@y.test', 's', 'b', 'pgtap:' || notification from t$$,
  '23505', null, 'notification idempotency_key is unique');
select throws_ok(
  $$insert into public.mailbox (school_id, notification_id, channel, to_address, body, provider_message_id)
    select maple, notification, 'email', 'x@y.test', 'again', 'dup' from t$$,
  '23505', null, 'one mailbox row per notification');
select throws_ok(
  $$insert into public.documents (school_id, family_id, kind, period, storage_path, ledger_line_count, byte_size,
                                  sha256, generated_at)
    select maple, anderson, 'statement', '2001-01', 'pgtap/other.pdf', 1, 1, repeat('c', 64), now() from t$$,
  '23505', null, 'one statement row per family and period');
select throws_ok(
  $$insert into public.notifications (school_id, family_id, channel, template, to_address, subject, body, idempotency_key)
    select maple, anderson, 'sms', 'balance_reminder', '+1555', 'no subject for sms', 'b', 'pgtap:sms' from t$$,
  '23514', null, 'SMS notifications have no subject');

-- ---- mailbox is append-only
select throws_ok($$update public.mailbox set body = 'changed' where provider_message_id = 'fake-email-pgtap'$$,
  null, null, 'mailbox rows cannot be updated');
select throws_ok($$delete from public.mailbox where provider_message_id = 'fake-email-pgtap'$$,
  null, null, 'mailbox rows cannot be deleted');

-- ---- storage bucket
select ok(exists (select 1 from storage.buckets where id = 'documents'), 'documents bucket exists');
select is((select public from storage.buckets where id = 'documents'), false, 'documents bucket is private');
select is((select allowed_mime_types from storage.buckets where id = 'documents'), array['application/pdf'],
  'documents bucket only takes PDFs');

-- ---- Realtime
select ok(
  (select count(*) = 3 from pg_publication_tables
   where pubname = 'supabase_realtime' and schemaname = 'public'
     and tablename in ('documents', 'notifications', 'mailbox')),
  'documents, notifications and mailbox are in the supabase_realtime publication');

-- ---- RLS: staff see their school only
select pg_temp.login_as('accountant@maple.test');
select is((select count(*) from public.documents where id in ((select anderson_doc from t), (select brooks_doc from t))),
  2::bigint, 'Maple accountant sees both Maple documents');
select is((select count(*) from public.mailbox where notification_id = (select notification from t)), 1::bigint,
  'Maple accountant sees the Maple mailbox');
select throws_ok($$update public.notifications set status = 'sent'$$, '42501', null,
  'staff cannot write notifications from the browser');
reset role;

select pg_temp.login_as('admin@riverside.test');
select is((select count(*) from public.documents where school_id = (select maple from t)), 0::bigint,
  'Riverside admin sees no Maple documents');
select is((select count(*) from public.notifications where school_id = (select maple from t)), 0::bigint,
  'Riverside admin sees no Maple notifications');
reset role;

-- ---- RLS: a parent sees only their own family's documents, and no notifications or mailbox
select pg_temp.login_as('parent1@maple.test');
select results_eq(
  $$select id from public.documents where id in ((select anderson_doc from t), (select brooks_doc from t))$$,
  $$select anderson_doc from t$$,
  'parent1 sees their own statement, not Brooks''');
select is((select count(*) from public.notifications), 0::bigint, 'parents do not read notifications');
select is((select count(*) from public.mailbox), 0::bigint, 'parents do not read the mailbox');
select throws_ok($$insert into public.documents (school_id, family_id, kind, period, storage_path, ledger_line_count,
                     byte_size, sha256, generated_at)
                   select maple, anderson, 'statement', '2001-02', 'x.pdf', 0, 1, repeat('d', 64), now() from t$$,
  '42501', null, 'parents cannot insert documents');
reset role;

-- ---- anon: nothing
set local role anon;
select throws_ok('select 1 from public.documents', '42501', null, 'anon cannot read documents');
reset role;

select * from finish();
rollback;
