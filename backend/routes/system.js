const express = require("express");
const { supabaseAdmin } = require("../db/supabaseAdmin");
const mk = require("../lib/market");
const News = require("../lib/news");
const llm = require("../lib/llm");
const { getLastScan } = require("../lib/scannerService");
const { sendTelegramMessage } = require("../lib/telegram");
const { staleReason, TF_SEC } = require("../lib/detection/engine");

const router = express.Router();
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => res.status(500).json({ error: e.message || String(e) }));

// GET /api/system/health — everything that can silently stop working, in one place
router.get("/health", wrap(async (req, res) => {
  const userId = req.user.id;
  const { data: cfg } = await supabaseAdmin.from("scanner_config").select("*").eq("user_id", userId).maybeSingle();
  const pairs = cfg?.pairs || [];
  const ai = llm.info();
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { count: aiCalls } = await supabaseAdmin.from("ai_analyses").select("id", { count: "exact", head: true }).eq("user_id", userId).gte("created_at", since).neq("status", "error");
  const feed = await News.ensure(); // cached; will not hammer the feed

  const perPair = [];
  const scan = getLastScan(userId), byPair = Object.fromEntries((scan?.results || []).map((r) => [r.pair, r]));
  for (const pair of pairs) {
    const { data } = await supabaseAdmin.from("market_candles").select("candle_time").eq("pair", pair).eq("timeframe", "M15").order("candle_time", { ascending: false }).limit(1);
    const { count } = await supabaseAdmin.from("market_candles").select("candle_time", { count: "exact", head: true }).eq("pair", pair).eq("timeframe", "M15");
    const last = data?.[0]?.candle_time || null;
    let stale = "No candles stored yet"; if (last) { try { stale = staleReason([{ time: last }], TF_SEC.M15, Date.now()); } catch { stale = null; } }
    perPair.push({ pair, m15Candles: count || 0, lastCandle: last, dataStatus: !last ? "missing" : stale ? "closed_or_stale" : "live", dataNote: stale, quote: mk.quoteState ? mk.quoteState(pair) : null, scan: byPair[pair] || null });
  }
  res.json({
    now: Date.now(),
    backend: { ok: true, schedulerEnabled: process.env.ENABLE_SCANNER_SCHEDULER !== "false", scanEveryMin: Number(process.env.SCAN_INTERVAL_MINUTES) || 15 },
    bridge: mk.bridgeInfo(),
    catalogSymbols: mk.getCatalog().length,
    scanner: { lastRunAt: scan?.at || null, pairs: pairs.length, minGrade: cfg?.min_grade_for_alert || null },
    ai: { configured: llm.available(), provider: ai.label, model: ai.model, mode: process.env.AI_ANALYST_MODE || "candidate", callsLast24h: aiCalls || 0, maxPerDay: Number(process.env.AI_MAX_CALLS_PER_DAY) || 40 },
    news: { events: feed.events.length, error: feed.error, fetchedAt: feed.at || null },
    telegram: { botTokenSet: !!process.env.TELEGRAM_BOT_TOKEN, chatIdSet: !!cfg?.telegram_chat_id, enabled: !!cfg?.telegram_enabled },
    security: require("../middleware/security").securityStatus(),
    pairs: perPair,
  });
}));

// POST /api/system/telegram-test
router.post("/telegram-test", wrap(async (req, res) => {
  const { data: cfg } = await supabaseAdmin.from("scanner_config").select("telegram_chat_id, telegram_enabled").eq("user_id", req.user.id).maybeSingle();
  if (!process.env.TELEGRAM_BOT_TOKEN) return res.status(400).json({ error: "TELEGRAM_BOT_TOKEN is not set on Render." });
  if (!cfg?.telegram_chat_id) return res.status(400).json({ error: "Add your Telegram chat id in Rules & Settings, save, then test again." });
  const r = await sendTelegramMessage(cfg.telegram_chat_id, "*Discipline* test message: alerts are working.");
  if (!r.ok) return res.status(400).json({ error: "Telegram refused the message. Check the bot token and that you pressed Start in the bot chat." });
  res.json({ ok: true });
}));

module.exports = router;
