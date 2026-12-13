-- 0004_rls: role helpers, row level security policies and table grants.
--
-- Roles (memberships.role): admin and accountant are "staff" of one school; a parent belongs to one family.
-- No policy ever grants access across schools. Route handlers repeat these checks (CLAUDE.md rule 5).

-- ---------------------------------------------------------------------------------------------------------
-- Helper functions. SECURITY DEFINER so they read memberships without recursing into its RLS policies.
-- They live in `private`, which the Data API does not expose.

create or replace function private.auth_role(p_school_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select m.role
  from public.memberships m
  where m.profile_id = (select auth.uid())
    and m.school_id = p_school_id;
$$;

create or replace function private.is_staff(p_school_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(private.auth_role(p_school_id) in ('admin', 'accountant'), false);
$$;

create or replace function private.is_admin(p_school_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(private.auth_role(p_school_id) = 'admin', false);
$$;

-- Families the current user belongs to as a parent.
create or replace function private.auth_family_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.family_id
  from public.memberships m
  where m.profile_id = (select auth.uid())
    and m.role = 'parent';
$$;

-- Schools the current user belongs to in any role.
create or replace function private.auth_school_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.school_id
  from public.memberships m
  where m.profile_id = (select auth.uid());
$$;

-- True if the current user is staff in a school where `p_profile_id` is a member.
create or replace function private.is_staff_of_member(p_profile_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships target
    join public.memberships me
      on me.school_id = target.school_id
     and me.profile_id = (select auth.uid())
     and me.role in ('admin', 'accountant')
    where target.profile_id = p_profile_id
  );
$$;

revoke all on function
  private.auth_role(uuid), private.is_staff(uuid), private.is_admin(uuid),
  private.auth_family_ids(), private.auth_school_ids(), private.is_staff_of_member(uuid)
  from public;
grant execute on function
  private.auth_role(uuid), private.is_staff(uuid), private.is_admin(uuid),
  private.auth_family_ids(), private.auth_school_ids(), private.is_staff_of_member(uuid)
  to authenticated, service_role;

-- Trigger functions are never called directly.
revoke all on function
  private.set_updated_at(), private.handle_new_user(), private.forbid_mutation(), private.audit_row()
  from public;

-- ---------------------------------------------------------------------------------------------------------
-- Enable RLS everywhere.
alter table public.schools enable row level security;
alter table public.profiles enable row level security;
alter table public.memberships enable row level security;
alter table public.families enable row level security;
alter table public.guardians enable row level security;
alter table public.students enable row level security;
alter table public.fee_plans enable row level security;
alter table public.enrollments enable row level security;
alter table public.discounts enable row level security;
alter table public.family_discounts enable row level security;
alter table public.student_discounts enable row level security;
alter table public.audit_log enable row level security;

-- ---------------------------------------------------------------------------------------------------------
-- schools
create policy schools_select_member on public.schools
  for select to authenticated
  using (id in (select private.auth_school_ids()));

create policy schools_update_admin on public.schools
  for update to authenticated
  using (private.is_admin(id))
  with check (private.is_admin(id));

-- profiles (written only by the auth.users trigger)
create policy profiles_select_self_or_staff on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or private.is_staff_of_member(id));

-- memberships
create policy memberships_select_self_or_staff on public.memberships
  for select to authenticated
  using (profile_id = (select auth.uid()) or private.is_staff(school_id));

create policy memberships_insert_admin on public.memberships
  for insert to authenticated
  with check (private.is_admin(school_id));

create policy memberships_update_admin on public.memberships
  for update to authenticated
  using (private.is_admin(school_id))
  with check (private.is_admin(school_id));

create policy memberships_delete_admin on public.memberships
  for delete to authenticated
  using (private.is_admin(school_id));

-- families
create policy families_select_staff_or_parent on public.families
  for select to authenticated
  using (private.is_staff(school_id) or id in (select private.auth_family_ids()));

create policy families_insert_staff on public.families
  for insert to authenticated
  with check (private.is_staff(school_id));

create policy families_update_staff on public.families
  for update to authenticated
  using (private.is_staff(school_id))
  with check (private.is_staff(school_id));

create policy families_delete_admin on public.families
  for delete to authenticated
  using (private.is_admin(school_id));

-- guardians
create policy guardians_select_staff_or_parent on public.guardians
  for select to authenticated
  using (private.is_staff(school_id) or family_id in (select private.auth_family_ids()));

create policy guardians_insert_staff on public.guardians
  for insert to authenticated
  with check (private.is_staff(school_id));

-- Staff update any guardian in their school; a parent only their own guardian row
-- (and only contact fields: see guardians_guard_parent_update below).
create policy guardians_update_staff_or_self on public.guardians
  for update to authenticated
  using (private.is_staff(school_id) or profile_id = (select auth.uid()))
  with check (private.is_staff(school_id) or profile_id = (select auth.uid()));

create policy guardians_delete_staff on public.guardians
  for delete to authenticated
  using (private.is_staff(school_id));

-- students
create policy students_select_staff_or_parent on public.students
  for select to authenticated
  using (private.is_staff(school_id) or family_id in (select private.auth_family_ids()));

create policy students_insert_admin on public.students
  for insert to authenticated
  with check (private.is_admin(school_id));

create policy students_update_admin on public.students
  for update to authenticated
  using (private.is_admin(school_id))
  with check (private.is_admin(school_id));

create policy students_delete_admin on public.students
  for delete to authenticated
  using (private.is_admin(school_id));

-- fee_plans, enrollments, discounts: staff read, admin write.
create policy fee_plans_select_staff on public.fee_plans
  for select to authenticated using (private.is_staff(school_id));
create policy fee_plans_insert_admin on public.fee_plans
  for insert to authenticated with check (private.is_admin(school_id));
create policy fee_plans_update_admin on public.fee_plans
  for update to authenticated using (private.is_admin(school_id)) with check (private.is_admin(school_id));
create policy fee_plans_delete_admin on public.fee_plans
  for delete to authenticated using (private.is_admin(school_id));

create policy enrollments_select_staff on public.enrollments
  for select to authenticated using (private.is_staff(school_id));
create policy enrollments_insert_admin on public.enrollments
  for insert to authenticated with check (private.is_admin(school_id));
create policy enrollments_update_admin on public.enrollments
  for update to authenticated using (private.is_admin(school_id)) with check (private.is_admin(school_id));
create policy enrollments_delete_admin on public.enrollments
  for delete to authenticated using (private.is_admin(school_id));

create policy discounts_select_staff on public.discounts
  for select to authenticated using (private.is_staff(school_id));
create policy discounts_insert_admin on public.discounts
  for insert to authenticated with check (private.is_admin(school_id));
create policy discounts_update_admin on public.discounts
  for update to authenticated using (private.is_admin(school_id)) with check (private.is_admin(school_id));
create policy discounts_delete_admin on public.discounts
  for delete to authenticated using (private.is_admin(school_id));

-- discount links: staff read and write.
create policy family_discounts_select_staff on public.family_discounts
  for select to authenticated using (private.is_staff(school_id));
create policy family_discounts_insert_staff on public.family_discounts
  for insert to authenticated with check (private.is_staff(school_id));
create policy family_discounts_update_staff on public.family_discounts
  for update to authenticated using (private.is_staff(school_id)) with check (private.is_staff(school_id));
create policy family_discounts_delete_staff on public.family_discounts
  for delete to authenticated using (private.is_staff(school_id));

create policy student_discounts_select_staff on public.student_discounts
  for select to authenticated using (private.is_staff(school_id));
create policy student_discounts_insert_staff on public.student_discounts
  for insert to authenticated with check (private.is_staff(school_id));
create policy student_discounts_update_staff on public.student_discounts
  for update to authenticated using (private.is_staff(school_id)) with check (private.is_staff(school_id));
create policy student_discounts_delete_staff on public.student_discounts
  for delete to authenticated using (private.is_staff(school_id));

-- audit_log: staff read; nobody writes directly (private.audit_row() inserts as definer).
create policy audit_log_select_staff on public.audit_log
  for select to authenticated using (private.is_staff(school_id));

-- ---------------------------------------------------------------------------------------------------------
-- Parents may change only contact fields (email, phone) of their own guardian row.
-- RLS is row-level, so the column restriction lives in a trigger. Service code (no auth.uid()) and staff
-- are not restricted here.
create or replace function private.guard_guardian_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select auth.uid()) is not null and not private.is_staff(old.school_id) then
    if (to_jsonb(new) - array['email', 'phone', 'updated_at'])
       is distinct from (to_jsonb(old) - array['email', 'phone', 'updated_at']) then
      raise exception 'parents may only update email and phone of their own guardian record'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.guard_guardian_update() from public;

create trigger guardians_guard_parent_update before update on public.guardians
  for each row execute function private.guard_guardian_update();

-- ---------------------------------------------------------------------------------------------------------
-- Grants. Supabase grants ALL on public tables to anon and authenticated by default.
-- anon: nothing. authenticated: plain DML only (RLS decides rows); never TRUNCATE (RLS does not apply to it).
revoke all on all tables in schema public from anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
revoke insert, update, delete on public.audit_log from authenticated;
revoke insert, update, delete on public.profiles from authenticated;

-- Same defaults for tables created by later migrations.
alter default privileges for role postgres in schema public revoke all on tables from anon;
alter default privileges for role postgres in schema public
  revoke truncate, references, trigger on tables from authenticated;
