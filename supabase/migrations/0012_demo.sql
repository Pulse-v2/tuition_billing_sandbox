-- Phase 8: the public demo's seed and its nightly reset.
--
-- private.seed_demo()          — the demo dataset (two schools, staff, 18 families). Idempotent: schools and auth users
--                                are upserted (names, time zones, billing days and passwords go back to the seeded
--                                values), everything else is inserted only when missing. `supabase/seed.sql` calls it.
-- private.demo_reset(job uuid) — wipe every tenant table and seed again, in one transaction. Used by the worker's
--                                nightly `demo.reset` job (DEMO_MODE=true only) and `pnpm demo:reset`.
--
-- The reset TRUNCATEs the ledger. That is a deliberate, demo-only exception to "the ledger is append-only": it is
-- not a correction to the books but the whole demo going back to day zero. Truncate does not fire the row-level
-- append-only triggers. Only service_role (and the owner) can execute these functions.

-- ---------------------------------------------------------------------------------------------------------
-- Upsert a confirmed email/password auth user (+ identity) with a deterministic id; returns the id.
create or replace function private.seed_demo_user(p_email text, p_full_name text, p_password_hash text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := md5('user:' || p_email)::uuid;
begin
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    -- GoTrue scans these as strings: NULL breaks sign-in.
    confirmation_token, recovery_token, email_change_token_new, email_change
  ) values (
    '00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', p_email, p_password_hash, now(),
    '{"provider": "email", "providers": ["email"]}'::jsonb, jsonb_build_object('full_name', p_full_name), now(), now(),
    '', '', '', ''
  )
  on conflict (id) do update set
    -- A visitor may have changed the password or started an email change through the Auth API: undo it.
    email = excluded.email,
    encrypted_password = excluded.encrypted_password,
    email_confirmed_at = coalesce(auth.users.email_confirmed_at, excluded.email_confirmed_at),
    raw_user_meta_data = excluded.raw_user_meta_data,
    email_change = '', email_change_token_new = '', recovery_token = '',
    banned_until = null,
    updated_at = now();

  insert into auth.identities (user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
  values (
    v_id, v_id::text, 'email',
    jsonb_build_object('sub', v_id::text, 'email', p_email, 'email_verified', true),
    now(), now(), now()
  )
  on conflict (provider_id, provider) do update set identity_data = excluded.identity_data, updated_at = now();

  -- The profile is created by the auth.users trigger; keep it in step on re-seed.
  update public.profiles set email = p_email, full_name = p_full_name where id = v_id;

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- Two schools; per school: 1 admin, 1 accountant, 9 families (14 students, 4 families with siblings),
-- 3 fee plans, a 10% sibling discount (2nd+ child) and one 25% scholarship.
-- Every user's password is `Password123!` (demo only). Emails:
--   admin@maple.test, accountant@maple.test, parent1..parent9@maple.test
--   admin@riverside.test, accountant@riverside.test, parent1..parent9@riverside.test
create or replace function private.seed_demo()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- Low bcrypt cost keeps the seed fast; GoTrue verifies any cost.
  v_pw text := extensions.crypt('Password123!', extensions.gen_salt('bf', 6));

  v_keys text[] := array['maple', 'riverside'];
  v_school_names text[] := array['Maple Grove Academy', 'Riverside Montessori'];
  v_timezones text[] := array['America/New_York', 'America/Los_Angeles'];
  v_plan_names text[] := array[
    ['Lower School (K-4)', 'Middle School (5-8)', 'Upper School (9-12)'],
    ['Primary (K-4)', 'Elementary (5-8)', 'Adolescent (9-12)']
  ];
  v_plan_cents bigint[] := array[[125000, 145000, 165000], [110000, 130000, 150000]];

  -- Children per family (same shape for both schools): 14 students, 4 families with siblings.
  v_children int[] := array[1, 2, 3, 1, 2, 1, 1, 2, 1];
  v_last_names text[] := array[
    ['Anderson', 'Brooks', 'Carter', 'Dalton', 'Evans', 'Fischer', 'Garcia', 'Hughes', 'Iverson'],
    ['Jensen', 'Kowalski', 'Lopez', 'Moreau', 'Nakamura', 'Okafor', 'Patel', 'Quinn', 'Rossi']
  ];
  v_guardian_first text[] := array['Emma', 'Liam', 'Olivia', 'Noah', 'Ava', 'Ethan', 'Sophia', 'Mason', 'Mia'];
  v_second_guardian_first text[] := array['James', 'Grace', 'Henry', 'Chloe', 'Lucas', 'Zoe', 'Owen', 'Lily', 'Jack'];
  v_child_first text[] := array[
    'Aiden', 'Bella', 'Caleb', 'Daisy', 'Eli', 'Fiona', 'Gavin', 'Hazel', 'Isaac', 'Julia',
    'Kai', 'Luna', 'Miles', 'Nora', 'Oscar', 'Piper', 'Ruby', 'Sam', 'Tessa', 'Wyatt'
  ];
  v_grades text[] := array['K', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'];

  v_key text;
  v_school uuid;
  v_family uuid;
  v_student uuid;
  v_user uuid;
  v_plan uuid;
  v_sibling uuid;
  v_scholarship uuid;
  v_email text;
  v_guardian_name text;
  v_phone text;
  v_grade_idx int;
  v_child_no int := 0;
begin
  for s in 1..2 loop
    v_key := v_keys[s];
    v_school := md5('school:' || v_key)::uuid;

    insert into public.schools (id, name, timezone, billing_day)
    values (v_school, v_school_names[s], v_timezones[s], 1)
    on conflict (id) do update
      set name = excluded.name, timezone = excluded.timezone, billing_day = excluded.billing_day;

    -- Staff.
    v_user := private.seed_demo_user('admin@' || v_key || '.test', initcap(v_key) || ' Admin', v_pw);
    insert into public.memberships (profile_id, school_id, role) values (v_user, v_school, 'admin')
    on conflict do nothing;

    v_user := private.seed_demo_user('accountant@' || v_key || '.test', initcap(v_key) || ' Accountant', v_pw);
    insert into public.memberships (profile_id, school_id, role) values (v_user, v_school, 'accountant')
    on conflict do nothing;

    -- Fee plans.
    for p in 1..3 loop
      insert into public.fee_plans (id, school_id, name, amount_cents)
      values (md5('plan:' || v_key || ':' || p)::uuid, v_school, v_plan_names[s][p], v_plan_cents[s][p])
      on conflict (id) do nothing;
    end loop;

    -- Discounts.
    v_sibling := md5('discount:' || v_key || ':sibling')::uuid;
    insert into public.discounts (id, school_id, name, kind, value, scope, rule)
    values (v_sibling, v_school, 'Sibling discount', 'percent', 1000, 'sibling', '{"applies_from_child": 2}')
    on conflict (id) do nothing;

    v_scholarship := md5('discount:' || v_key || ':scholarship')::uuid;
    insert into public.discounts (id, school_id, name, kind, value, scope)
    values (v_scholarship, v_school, 'Merit scholarship', 'percent', 2500, 'scholarship')
    on conflict (id) do nothing;

    -- Families, guardians, parents, students, enrollments.
    for f in 1..9 loop
      v_family := md5('family:' || v_key || ':' || f)::uuid;
      v_email := 'parent' || f || '@' || v_key || '.test';
      v_guardian_name := v_guardian_first[f] || ' ' || v_last_names[s][f];
      v_phone := '+1555' || lpad((s * 100 + f)::text, 7, '0');

      v_user := private.seed_demo_user(v_email, v_guardian_name, v_pw);

      -- A family that exists already (re-seed without a reset) keeps its guardians, students and discounts.
      if exists (select 1 from public.families where id = v_family) then
        v_child_no := v_child_no + v_children[f];
        continue;
      end if;

      insert into public.families (id, school_id, name, billing_email, phone)
      values (v_family, v_school, v_last_names[s][f] || ' family', v_email, v_phone);

      insert into public.memberships (profile_id, school_id, role, family_id)
      values (v_user, v_school, 'parent', v_family)
      on conflict do nothing;

      insert into public.guardians (family_id, school_id, profile_id, name, email, phone, is_primary)
      values (v_family, v_school, v_user, v_guardian_name, v_email, v_phone, true);

      -- Every other family has a second guardian without a login.
      if f % 2 = 0 then
        insert into public.guardians (family_id, school_id, name, email, is_primary)
        values (
          v_family, v_school, v_second_guardian_first[f] || ' ' || v_last_names[s][f],
          lower(v_second_guardian_first[f]) || '.' || lower(v_last_names[s][f]) || '@example.test', false
        );
      end if;

      for c in 1..v_children[f] loop
        v_child_no := v_child_no + 1;
        v_student := md5('student:' || v_key || ':' || f || ':' || c)::uuid;
        v_grade_idx := ((f * 3 + c * 4) % 13) + 1;

        insert into public.students (id, family_id, school_id, first_name, last_name, grade)
        values (
          v_student, v_family, v_school,
          v_child_first[((v_child_no - 1) % 20) + 1], v_last_names[s][f], v_grades[v_grade_idx]
        );

        v_plan := md5('plan:' || v_key || ':' || (case when v_grade_idx <= 5 then 1 when v_grade_idx <= 9 then 2 else 3 end))::uuid;
        insert into public.enrollments (school_id, student_id, fee_plan_id, starts_on)
        values (v_school, v_student, v_plan, date '2026-09-01');
      end loop;

      if v_children[f] >= 2 then
        insert into public.family_discounts (school_id, family_id, discount_id)
        values (v_school, v_family, v_sibling);
      end if;

      -- Scholarship for the first child of family 4.
      if f = 4 then
        insert into public.student_discounts (school_id, student_id, discount_id)
        values (v_school, md5('student:' || v_key || ':4:1')::uuid, v_scholarship);
      end if;
    end loop;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- Wipe the demo and seed it again. Returns the Storage paths of the documents that existed, so the caller can
-- delete the files (Storage is not transactional). `p_keep_job` is the running demo.reset job: it survives so it can
-- complete, and its idempotency key keeps today's reset from being enqueued again.
create or replace function private.demo_reset(p_keep_job uuid default null)
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_paths text[];
begin
  select coalesce(array_agg(storage_path order by storage_path), '{}') into v_paths from public.documents;

  delete from public.jobs where id is distinct from p_keep_job;

  -- Every tenant table. Kept: schools and profiles (upserted by the seed: ids are stable, sessions stay valid), jobs
  -- (emptied above) and worker_heartbeats. supabase/tests/demo_reset.test.sql fails if a new table is in neither list.
  truncate table
    public.memberships, public.guardians, public.students, public.families,
    public.fee_plans, public.enrollments, public.discounts, public.family_discounts, public.student_discounts,
    public.audit_log,
    public.ledger_accounts, public.journal_entries, public.journal_lines,
    public.invoices, public.invoice_lines, public.adjustments,
    public.payments, public.webhook_events,
    public.chaos_flags, public.ops_actions,
    public.documents, public.notifications, public.mailbox;

  perform private.seed_demo();
  return v_paths;
end;
$$;

revoke all on function private.seed_demo_user(text, text, text) from public, anon, authenticated;
revoke all on function private.seed_demo() from public, anon, authenticated;
revoke all on function private.demo_reset(uuid) from public, anon, authenticated;
grant execute on function private.seed_demo() to service_role;
grant execute on function private.demo_reset(uuid) to service_role;
