-- Fixes "JSON object requested, multiple (or no) rows returned" on Rules & Settings.
-- Keeps the newest rules row per user and stops duplicates from happening again.
delete from rules
where ctid not in (select distinct on (user_id) ctid from rules order by user_id, updated_at desc);

create unique index if not exists rules_one_row_per_user on rules (user_id);

notify pgrst, 'reload schema';
