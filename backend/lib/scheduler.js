const { supabaseAdmin } = require("../db/supabaseAdmin");
const { runScanForUser } = require("./scannerService");
const Relay = require("./relay");
const News = require("./news");

let timer = null, running = false, defaultMinutes = 15, lastPrune = 0;

// Retention: M5 candles are the bulk of the table (about 290 a day per pair). Keep M5_RETENTION_DAYS (default 90) of them;
// M15 and everything above it is kept forever (it is small and the Backtest wants deep history). Runs about once a day.
async function pruneCandles() {
  if (Date.now() - lastPrune < 23 * 3600 * 1000) return;
  lastPrune = Date.now();
  const days = Math.max(Number(process.env.M5_RETENTION_DAYS) || 90, 14);
  const cutoff = new Date(Date.now() - days * 86400 * 1000).toISOString();
  const { error, count } = await supabaseAdmin.from("market_candles").delete({ count: "exact" }).eq("timeframe", "M5").lt("candle_time", cutoff);
  if (error) console.error("[retention] M5 prune failed:", error.message); else console.log(`[retention] pruned ${count ?? 0} M5 candles older than ${days} days`);
}
const lastRun = new Map(); // user_id -> ms of the last scan this scheduler started

// Wakes up every minute and scans each user whose own "scan interval" (Settings -> Scanner) has elapsed.
async function tick() {
  if (running) return; // never overlap: a slow scan must finish before the next round starts
  running = true;
  try {
    Relay.cancelStaleOrders(supabaseAdmin).catch((e) => console.error("[relay] stale orders:", e.message));
    News.ensure().catch((e) => console.error("[news]", e.message)); // keeps the calendar fresh without anyone opening the page (hourly, guarded by its own cache)
    pruneCandles().catch((e) => console.error("[retention]", e.message));
    const { data: configs, error } = await supabaseAdmin.from("scanner_config").select("user_id, scan_interval_minutes");
    if (error) { console.error("[scheduler] Failed to load scanner configs:", error.message); return; }
    for (const cfg of configs || []) {
      const every = Math.min(Math.max(Number(cfg.scan_interval_minutes) || defaultMinutes, 5), 240) * 60 * 1000;
      if (Date.now() - (lastRun.get(cfg.user_id) || 0) < every - 5000) continue;
      lastRun.set(cfg.user_id, Date.now());
      try {
        const results = await runScanForUser(cfg.user_id);
        const produced = results.filter((r) => !r.skipped);
        if (produced.length > 0) console.log(`[scheduler] ${produced.length} signal(s) for user ${cfg.user_id}`);
      } catch (err) {
        console.error(`[scheduler] Scan failed for user ${cfg.user_id}:`, err.message);
      }
    }
  } finally { running = false; }
}

// A one-minute heartbeat; each user's own interval decides whether a scan is due. SCAN_INTERVAL_MINUTES is only the fallback.
function startScheduler(intervalMinutes = 15) {
  if (timer) clearInterval(timer);
  defaultMinutes = intervalMinutes;
  console.log(`[scheduler] Heartbeat every minute; scans follow each user's scan interval (fallback ${intervalMinutes} min).`);
  timer = setInterval(() => tick().catch((e) => console.error("[scheduler]", e.message)), 60 * 1000);
  // Run once shortly after boot too, so signals aren't stale on a fresh deploy.
  setTimeout(() => tick().catch((e) => console.error("[scheduler]", e.message)), 15 * 1000);
}

module.exports = { startScheduler, pruneCandles };
