-- v49: resting MT5 orders (limit / stop) on demo accounts.
alter table paper_positions add column if not exists mt5_order bigint;          -- MT5 order number of a resting order
alter table exec_commands drop constraint if exists exec_commands_type_check;
alter table exec_commands add constraint exec_commands_type_check check (type in ('open','close','modify','pending_open','cancel_order'));
create index if not exists paper_positions_mt5_order on paper_positions (mt5_order) where mt5_order is not null;
notify pgrst, 'reload schema';
