-- MT5 execution relay: linked broker accounts + order command queue.
alter table paper_positions add column if not exists mt5_ticket bigint;
alter table paper_positions add column if not exists relay_login text;
alter table paper_positions add column if not exists relay_state text;   -- sending | live | closing | failed
alter table paper_positions add column if not exists relay_error text;

create table if not exists broker_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  label text not null default '',
  login text not null,
  server text not null default '',
  mode text not null default 'demo' check (mode in ('demo','live')),
  armed boolean not null default false,          -- true = orders from the Terminal go to this MT5 account
  live_unlocked boolean not null default false,  -- extra switch, required for mode = live
  created_at timestamptz not null default now(),
  unique (user_id, login)
);
create table if not exists exec_commands (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  position_id uuid,
  type text not null check (type in ('open','close','modify')),
  payload jsonb not null default '{}'::jsonb,
  login text not null,
  live boolean not null default false,
  status text not null default 'pending' check (status in ('pending','sent','done','failed','expired')),
  result jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  sent_at timestamptz
);
create index if not exists exec_commands_status on exec_commands (status, created_at);
alter table broker_accounts enable row level security;
alter table exec_commands enable row level security;
-- No policies on purpose: only the backend (service role) reads or writes these.
notify pgrst, 'reload schema';
