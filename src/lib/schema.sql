-- RaceKit Multi-User PostgreSQL Schema for Supabase (hardened RLS + explicit grants)

-- 1. Athlete Profiles
create table if not exists public.profiles (
  id uuid references auth.users (id) on delete cascade primary key,
  email text not null,
  name text,
  avatar_url text,
  weekly_target_miles numeric default 30.0,
  longest_run_miles numeric default 10.0,
  garmlink_connected boolean default false,
  created_at timestamptz default timezone('utc'::text, now()) not null,
  updated_at timestamptz default timezone('utc'::text, now()) not null
);

alter table public.profiles enable row level security;
revoke all on table public.profiles from anon;
grant select, insert, update, delete on table public.profiles to authenticated;

create policy "Users can view own profile"
  on public.profiles for select
  to authenticated
  using ((select auth.uid()) = id);

create policy "Users can insert own profile"
  on public.profiles for insert
  to authenticated
  with check ((select auth.uid()) = id);

create policy "Users can update own profile"
  on public.profiles for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

create policy "Users can delete own profile"
  on public.profiles for delete
  to authenticated
  using ((select auth.uid()) = id);

-- 2. User Workouts & Schedule
create table if not exists public.user_workouts (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users (id) on delete cascade not null,
  plan_focus text not null,
  workouts jsonb not null default '{}'::jsonb,
  updated_at timestamptz default timezone('utc'::text, now()) not null,
  unique (user_id, plan_focus)
);

alter table public.user_workouts enable row level security;
revoke all on table public.user_workouts from anon;
grant select, insert, update, delete on table public.user_workouts to authenticated;

create policy "Users can view own workouts"
  on public.user_workouts for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can insert own workouts"
  on public.user_workouts for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can update own workouts"
  on public.user_workouts for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users can delete own workouts"
  on public.user_workouts for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- 3. User PRs and Efforts
create table if not exists public.user_efforts (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users (id) on delete cascade not null,
  efforts jsonb not null default '[]'::jsonb,
  updated_at timestamptz default timezone('utc'::text, now()) not null,
  unique (user_id)
);

alter table public.user_efforts enable row level security;
revoke all on table public.user_efforts from anon;
grant select, insert, update, delete on table public.user_efforts to authenticated;

create policy "Users can view own efforts"
  on public.user_efforts for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can insert own efforts"
  on public.user_efforts for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can update own efforts"
  on public.user_efforts for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users can delete own efforts"
  on public.user_efforts for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- 4. User Garmlink Watch Credentials
create table if not exists public.user_garmlink_configs (
  user_id uuid references auth.users (id) on delete cascade primary key,
  access_token text,
  api_key text,
  connected_at timestamptz default timezone('utc'::text, now()) not null
);

alter table public.user_garmlink_configs enable row level security;
revoke all on table public.user_garmlink_configs from anon;
grant select, insert, update, delete on table public.user_garmlink_configs to authenticated;

create policy "Users can view own garmlink config"
  on public.user_garmlink_configs for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can insert own garmlink config"
  on public.user_garmlink_configs for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can update own garmlink config"
  on public.user_garmlink_configs for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users can delete own garmlink config"
  on public.user_garmlink_configs for delete
  to authenticated
  using ((select auth.uid()) = user_id);
