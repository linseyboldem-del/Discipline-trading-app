-- Links journal trades to the scanner signal they came from (run once in the Supabase SQL editor).
alter table paper_positions add column if not exists signal_id uuid;
alter table trades add column if not exists signal_id uuid;
alter table trades add column if not exists signal_grade text;
alter table trades add column if not exists signal_ai text;
