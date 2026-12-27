-- v26: hard lock memory + server-side price alerts. Safe to run more than once.
create table if not exists discipline_locks (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  reason text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, day)
);
create table if not exists price_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  pair text not null,
  price numeric not null,
  dir text not null check (dir in ('above','below')),
  note text,
  created_at timestamptz not null default now(),
  fired_at timestamptz
);
create index if not exists price_alerts_user_idx on price_alerts (user_id, fired_at);
alter table discipline_locks enable row level security;
alter table price_alerts enable row level security;
drop policy if exists discipline_locks_own on discipline_locks;
create policy discipline_locks_own on discipline_locks for select using (auth.uid() = user_id);
drop policy if exists price_alerts_own on price_alerts;
create policy price_alerts_own on price_alerts for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
notify pgrst, 'reload schema';
