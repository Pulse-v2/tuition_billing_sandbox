-- 0002_core_tables: schools, people, families, students, fee plans, enrollments, discounts.
--
-- Every child table carries school_id, kept consistent with its parent through composite foreign keys
-- ((x_id, school_id) -> parent(id, school_id)). A row can never point at another school's data, and RLS
-- policies / the audit trigger can read school_id straight off the row.

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------
-- Shared trigger: keep updated_at current.
create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
create table public.schools (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  timezone text not null default 'America/New_York',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger schools_set_updated_at before update on public.schools
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null default '',
  email text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger profiles_set_updated_at before update on public.profiles
  for each row execute function private.set_updated_at();

-- Every new auth user gets a profile.
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, coalesce(new.email, ''), coalesce(new.raw_user_meta_data ->> 'full_name', ''))
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();

-- ---------------------------------------------------------------------------------------------------------
create table public.families (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools (id) on delete restrict,
  name text not null check (length(trim(name)) > 0),
  billing_email text not null,
  phone text,
  stripe_customer_id text unique,
  status text not null default 'active' check (status in ('active', 'inactive', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, school_id)
);

create index families_school_id_idx on public.families (school_id);

create trigger families_set_updated_at before update on public.families
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------------------------------------
create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles (id) on delete cascade,
  school_id uuid not null references public.schools (id) on delete restrict,
  role text not null check (role in ('admin', 'accountant', 'parent')),
  family_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (profile_id, school_id),
  -- Parents belong to exactly one family; staff to none.
  constraint memberships_parent_family_chk check ((role = 'parent') = (family_id is not null)),
  constraint memberships_family_same_school_fk foreign key (family_id, school_id)
    references public.families (id, school_id) on delete cascade
);

create index memberships_school_id_idx on public.memberships (school_id);
create index memberships_family_id_idx on public.memberships (family_id);

create trigger memberships_set_updated_at before update on public.memberships
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------------------------------------
create table public.guardians (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null,
  school_id uuid not null,
  profile_id uuid references public.profiles (id) on delete set null,
  name text not null check (length(trim(name)) > 0),
  email text,
  phone text,
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint guardians_family_same_school_fk foreign key (family_id, school_id)
    references public.families (id, school_id) on delete cascade
);

create index guardians_family_id_idx on public.guardians (family_id);
create index guardians_school_id_idx on public.guardians (school_id);
create index guardians_profile_id_idx on public.guardians (profile_id);
create unique index guardians_one_primary_per_family on public.guardians (family_id) where is_primary;

create trigger guardians_set_updated_at before update on public.guardians
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------------------------------------
create table public.students (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null,
  school_id uuid not null,
  first_name text not null check (length(trim(first_name)) > 0),
  last_name text not null check (length(trim(last_name)) > 0),
  grade text not null,
  status text not null default 'active' check (status in ('active', 'withdrawn', 'graduated')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, school_id),
  constraint students_family_same_school_fk foreign key (family_id, school_id)
    references public.families (id, school_id) on delete restrict
);

create index students_family_id_idx on public.students (family_id);
create index students_school_id_idx on public.students (school_id);

create trigger students_set_updated_at before update on public.students
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------------------------------------
create table public.fee_plans (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools (id) on delete restrict,
  name text not null check (length(trim(name)) > 0),
  amount_cents bigint not null check (amount_cents >= 0),
  frequency text not null default 'monthly' check (frequency in ('monthly')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (school_id, name),
  unique (id, school_id)
);

create trigger fee_plans_set_updated_at before update on public.fee_plans
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------------------------------------
create table public.enrollments (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  student_id uuid not null,
  fee_plan_id uuid not null,
  starts_on date not null,
  ends_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint enrollments_dates_chk check (ends_on is null or ends_on >= starts_on),
  constraint enrollments_student_same_school_fk foreign key (student_id, school_id)
    references public.students (id, school_id) on delete cascade,
  constraint enrollments_fee_plan_same_school_fk foreign key (fee_plan_id, school_id)
    references public.fee_plans (id, school_id) on delete restrict
);

create index enrollments_school_id_idx on public.enrollments (school_id);
create index enrollments_student_id_idx on public.enrollments (student_id);
create index enrollments_fee_plan_id_idx on public.enrollments (fee_plan_id);

create trigger enrollments_set_updated_at before update on public.enrollments
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------------------------------------
-- value: percent -> basis points (1000 = 10%, max 10000); fixed -> cents.
create table public.discounts (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools (id) on delete restrict,
  name text not null check (length(trim(name)) > 0),
  kind text not null check (kind in ('percent', 'fixed')),
  value bigint not null,
  scope text not null check (scope in ('sibling', 'scholarship', 'manual')),
  rule jsonb not null default '{}'::jsonb,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (school_id, name),
  unique (id, school_id),
  constraint discounts_value_chk check (
    (kind = 'percent' and value between 0 and 10000) or (kind = 'fixed' and value >= 0)
  )
);

create trigger discounts_set_updated_at before update on public.discounts
  for each row execute function private.set_updated_at();

create table public.family_discounts (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  family_id uuid not null,
  discount_id uuid not null,
  created_at timestamptz not null default now(),
  unique (family_id, discount_id),
  constraint family_discounts_family_same_school_fk foreign key (family_id, school_id)
    references public.families (id, school_id) on delete cascade,
  constraint family_discounts_discount_same_school_fk foreign key (discount_id, school_id)
    references public.discounts (id, school_id) on delete restrict
);

create index family_discounts_school_id_idx on public.family_discounts (school_id);
create index family_discounts_discount_id_idx on public.family_discounts (discount_id);

create table public.student_discounts (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  student_id uuid not null,
  discount_id uuid not null,
  created_at timestamptz not null default now(),
  unique (student_id, discount_id),
  constraint student_discounts_student_same_school_fk foreign key (student_id, school_id)
    references public.students (id, school_id) on delete cascade,
  constraint student_discounts_discount_same_school_fk foreign key (discount_id, school_id)
    references public.discounts (id, school_id) on delete restrict
);

create index student_discounts_school_id_idx on public.student_discounts (school_id);
create index student_discounts_discount_id_idx on public.student_discounts (discount_id);
