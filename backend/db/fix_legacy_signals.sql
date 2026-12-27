-- One-off cleanup: retire signals from the old engine (no plan, reward smaller than risk).
update signals set status = 'expired'
where status = 'new' and (reasoning->'plan') is null;
