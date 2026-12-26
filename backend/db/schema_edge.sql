-- Terminal extras: guardrail settings, daily pre-market plan, notebook.
create table if not exists edge_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create table if not exists daily_plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  bias jsonb not null default '{}'::jsonb,      -- { "GOLD": {"dir":"bullish","note":"..."} }
  routine jsonb not null default '[]'::jsonb,   -- [true,false,...]
  intention text,
  locked boolean not null default false,
  review text,
  created_at timestamptz not null default now(),
  unique (user_id, day)
);
create table if not exists notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default '',
  body text not null default '',
  tag text,
  pinned boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table edge_settings enable row level security;
alter table daily_plans enable row level security;
alter table notes enable row level security;
drop policy if exists edge_settings_own on edge_settings; create policy edge_settings_own on edge_settings for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists daily_plans_own on daily_plans; create policy daily_plans_own on daily_plans for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists notes_own on notes; create policy notes_own on notes for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
notify pgrst, 'reload schema';
