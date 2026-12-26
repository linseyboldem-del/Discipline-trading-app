-- =====================================================================
-- Terminal module (live charts + paper trading) - additive migration.
-- Run once in the Supabase SQL editor. Safe to run twice.
-- =====================================================================

create table if not exists paper_positions (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references auth.users(id) on delete cascade,
  pair text not null,
  direction text not null check (direction in ('long','short')),
  order_type text not null default 'market' check (order_type in ('market','limit','stop')),
  status text not null default 'open' check (status in ('pending','open','closed','cancelled')),
  lots numeric not null,
  entry_price numeric not null,          -- requested price while pending, real fill once open
  stop_loss numeric,
  take_profit numeric,
  risk_amount numeric,                   -- $ risked at the stop
  risk_percent numeric,
  checklist_ok boolean not null default false,
  trade_id uuid references trades(id) on delete set null,   -- auto-journal link
  opened_at timestamptz,
  closed_at timestamptz,
  close_price numeric,
  pnl numeric,                           -- account-currency profit/loss
  r_multiple numeric,
  close_reason text check (close_reason in ('sl','tp','manual','exit_all')),
  created_at timestamptz not null default now()
);

alter table paper_positions enable row level security;

drop policy if exists "paper_positions_select_own" on paper_positions;
create policy "paper_positions_select_own" on paper_positions
  for select using (auth.uid() = user_id);
-- No insert/update policy on purpose: only the backend (service key) writes.

create index if not exists idx_paper_user_status on paper_positions (user_id, status);
create index if not exists idx_paper_status_pair on paper_positions (status, pair);

notify pgrst, 'reload schema';
