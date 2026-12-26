-- AI analyst + news cache. Run once in the Supabase SQL editor.
create table if not exists ai_analyses (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references auth.users(id) on delete cascade,
  pair text not null,
  candle_time timestamptz not null,            -- last CLOSED entry candle that was analysed
  trigger text not null default 'manual',      -- manual | candidate | scheduled
  model text,
  verdict text not null check (verdict in ('long','short','none')),
  status text not null check (status in ('valid','rejected','no_trade','error')),
  confidence int,
  bias text,
  entry numeric, stop_loss numeric, tp1 numeric, tp2 numeric, tp3 numeric, planned_rr numeric,
  summary text,
  analysis jsonb,                               -- full parsed reply from Claude
  reject_reason text,
  notified boolean not null default false,
  input_tokens int, output_tokens int,
  created_at timestamptz not null default now()
);
alter table ai_analyses enable row level security;
drop policy if exists "ai_analyses_own" on ai_analyses;
create policy "ai_analyses_own" on ai_analyses for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create index if not exists idx_ai_analyses_user_time on ai_analyses (user_id, created_at desc);
create index if not exists idx_ai_analyses_pair on ai_analyses (user_id, pair, candle_time desc);

-- saved copy of the economic calendar so a server restart never needs to hit the rate-limited feed
create table if not exists news_cache (
  id int primary key,
  events jsonb not null default '[]',
  fetched_at timestamptz not null default now()
);
alter table news_cache enable row level security;
drop policy if exists "news_cache_service_only" on news_cache;
create policy "news_cache_service_only" on news_cache for all using (false) with check (false);
