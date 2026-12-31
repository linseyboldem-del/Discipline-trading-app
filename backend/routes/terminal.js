// Terminal API (authenticated user routes) + bridge ingest routes (scanner key).
const express = require("express");
const { supabaseAdmin } = require("../db/supabaseAdmin");
const engine = require("../lib/paperEngine");
const mk = require("../lib/market");
const Relay = require("../lib/relay");
const Disc = require("../lib/discipline");
const HL = require("../lib/hardLock");
const G = require("../lib/guardrails");
const Alerts = require("../lib/alerts");

// Streamed by default (your scanner pairs). Everything else streams on demand.
const DEFAULT_PAIRS = ["GOLD", "EURUSD", "GBPUSD", "USDJPY", "US30Cash", "Nasdaq", "BTCUSD", "GER40Cash"];
const TFS = ["D1", "H4", "H1", "M15", "M5"];
const PAIR_RE = /^[A-Za-z0-9._#&-]{2,24}$/;

function wrap(fn) {
  return async (req, res) => {
    try { await fn(req, res); }
    catch (e) {
      if (e instanceof engine.OrderError) return res.status(e.status).json({ error: e.message, reasons: e.reasons });
      console.error("[terminal]", e);
      res.status(500).json({ error: e.message || "Server error" });
    }
  };
}
const symList = (s) => String(s || "").split(",").map((x) => x.trim()).filter((x) => PAIR_RE.test(x)).slice(0, 60);

function userRouter(db) {
  const r = express.Router();
  // anything that changes orders, positions or alerts: a runaway script or a stolen session cannot spam the broker
  const mutLimit = require("../middleware/security").rateLimit({ windowMs: 60000, max: 60, key: (q) => q.user?.id || q.ip, name: "order actions" });
  r.use((req, res, next) => (["POST", "PATCH", "PUT", "DELETE"].includes(req.method) ? mutLimit(req, res, next) : next()));

  r.get("/bootstrap", wrap(async (req, res) => res.json({ defaultPairs: DEFAULT_PAIRS, timeframes: TFS })));

  r.get("/instruments", wrap(async (req, res) => {
    const list = mk.getCatalog();
    const counts = {};
    for (const c of list) counts[c.category] = (counts[c.category] || 0) + 1;
    res.json({ instruments: list, counts, ready: list.length > 0, bridge: mk.bridgeInfo() });
  }));

  // Asking for quotes also tells the bridge which symbols to stream.
  r.get("/quotes", wrap(async (req, res) => {
    const symbols = symList(req.query.symbols);
    const list = symbols.length ? symbols : DEFAULT_PAIRS;
    mk.touchSymbols(list);
    res.json(mk.quotesFor(list));
  }));

  r.get("/candles", wrap(async (req, res) => {
    const pair = String(req.query.pair || ""), tf = String(req.query.timeframe || "");
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 300, 1), 5000);
    if (!PAIR_RE.test(pair) || !TFS.includes(tf)) return res.status(400).json({ error: "Invalid pair or timeframe" });
    mk.touchCandles(pair, tf);
    // PostgREST returns at most 1000 rows per request, so deeper history is read in pages
    let data = [], error = null;
    for (let from = 0; from < limit; from += 1000) {
      const to = Math.min(from + 999, limit - 1);
      const r2 = await db.from("market_candles").select("candle_time,open,high,low,close,volume")
        .eq("pair", pair).eq("timeframe", tf).order("candle_time", { ascending: false }).range(from, to);
      if (r2.error) { error = r2.error; break; }
      data = data.concat(r2.data || []);
      if ((r2.data || []).length < to - from + 1) break;
    }
    if (error) return res.status(500).json({ error: error.message });
    res.json({ candles: (data || []).reverse() });
  }));

  r.get("/account", wrap(async (req, res) => res.json(await engine.getAccount(db, req.user.id))));

  // Dashboard + sidebar: today's discipline, Edge Score (last 30 days) and the Protection Ready checklist
  r.get("/discipline", wrap(async (req, res) => {
    const now = new Date();
    const [account, rulesQ, edgeQ, profQ] = await Promise.all([
      engine.getAccount(db, req.user.id, now),
      db.from("rules").select("*").eq("user_id", req.user.id).order("updated_at", { ascending: false }).limit(1).maybeSingle(),
      db.from("edge_settings").select("data").eq("user_id", req.user.id).maybeSingle().then((x) => x, () => ({ data: null })),
      db.from("profiles").select("timezone").eq("id", req.user.id).maybeSingle(),
    ]);
    const tz = profQ.data?.timezone || "Africa/Nairobi";
    const since = new Date(now.getTime() - 30 * 86400000).toISOString().slice(0, 10);
    const { data: trades } = await db.from("trades").select("trade_date,outcome,realized_r,followed_plan,rule_violations,risk_percent,emotion_before").eq("user_id", req.user.id).gte("trade_date", since);
    const rules = rulesQ.data || {};
    res.json({
      account, edgeScore: Disc.edgeScore(trades || [], rules.max_risk_percent),
      today: Disc.todaySummary(trades || [], HL.dayKey(now, tz)), protection: Disc.protection(rules, edgeQ.data?.data || null),
    });
  }));

  // Server-side price alerts (fire to Telegram even with the Terminal closed)
  r.get("/alerts", wrap(async (req, res) => res.json({ alerts: await Alerts.list(db, req.user.id) })));
  r.post("/alerts", wrap(async (req, res) => {
    const a = await Alerts.create(db, req.user.id, req.body || {});
    mk.touchSymbols([a.pair]);
    res.status(201).json({ alert: a });
  }));
  r.delete("/alerts/:id", wrap(async (req, res) => res.json(await Alerts.remove(db, req.user.id, req.params.id))));

  r.get("/positions", wrap(async (req, res) => {
    const status = req.query.status;
    if (status === "failed") { // orders MT5 refused or that never reached it, last 15 minutes
      const { data: f } = await db.from("paper_positions").select("*").eq("user_id", req.user.id).eq("status", "cancelled").not("relay_error", "is", null).order("created_at", { ascending: false }).limit(5);
      return res.json({ positions: (f || []).filter((p) => Date.now() - new Date(p.created_at) < 15 * 60000) });
    }
    const statuses = status === "closed" ? ["closed"] : status === "pending" ? ["pending"] : ["open"];
    let q = db.from("paper_positions").select("*").eq("user_id", req.user.id).in("status", statuses);
    q = statuses[0] === "closed" ? q.order("closed_at", { ascending: false }).limit(50) : q.order("created_at", { ascending: false });
    const { data, error } = await q;
    if (error) return res.status(500).json({ error: error.message });
    mk.touchSymbols((data || []).map((p) => p.pair));
    res.json({ positions: data || [] });
  }));

  r.post("/orders", wrap(async (req, res) => res.status(201).json({ position: await engine.placeOrder(db, req.user.id, req.body || {}) })));
  r.patch("/positions/:id", wrap(async (req, res) => res.json({ position: await engine.modifyLevels(db, req.user.id, req.params.id, req.body || {}) })));
  r.post("/positions/close-all", wrap(async (req, res) => res.json(await engine.closeAll(db, req.user.id))));
  r.post("/positions/:id/close", wrap(async (req, res) => res.json({ position: await engine.closeManual(db, req.user.id, req.params.id) })));
  r.post("/positions/:id/partial", wrap(async (req, res) => res.json(await engine.closePartial(db, req.user.id, req.params.id, Number(req.body?.fraction) || 0.5))));
  r.post("/positions/:id/breakeven", wrap(async (req, res) => res.json({ position: await engine.breakeven(db, req.user.id, req.params.id) })));
  r.delete("/orders/:id", wrap(async (req, res) => res.json(await engine.cancelPending(db, req.user.id, req.params.id))));

  return r;
}

// Pairs chosen in Rules & Settings > Scanner. Cached for a minute; the bridge streams and scans them.
let scanCache = { at: 0, pairs: [] };
async function scanPairs(db) {
  if (Date.now() - scanCache.at < 60000) return scanCache.pairs;
  try {
    const { data } = await db.from("scanner_config").select("pairs");
    const set = new Set();
    for (const r of data || []) for (const p of r.pairs || []) if (typeof p === "string" && /^[A-Za-z0-9._#&-]{2,24}$/.test(p)) set.add(p);
    scanCache = { at: Date.now(), pairs: [...set].slice(0, 40) };
  } catch { scanCache = { at: Date.now(), pairs: scanCache.pairs }; }
  return scanCache.pairs;
}

// Bridge -> backend. Guarded by X-Scanner-Key (same key the scanner bridge already uses).
function ingestRouter(db) {
  const r = express.Router();

  // economic calendar pushed by the bridge (its home IP is not rate-limited like Render's)
  r.post("/news", wrap(async (req, res) => {
    const raw = req.body?.raw;
    if (!Array.isArray(raw) || !raw.length) return res.status(400).json({ error: "raw array required" });
    res.json({ ingested: await require("../lib/news").ingest(raw) });
  }));

  r.post("/ticks", wrap(async (req, res) => {
    const { quotes, specs, bridge, account, closed_deals, results, order_events } = req.body || {};
    mk.noteBridge(bridge);
    if (account) Relay.setBridgeAccount(account);
    if (Array.isArray(results)) await Relay.applyResults(db, results).catch((e) => console.error("[relay] results:", e.message));
    if (Array.isArray(order_events)) await Relay.applyOrderEvents(db, order_events).catch((e) => console.error("[relay] order events:", e.message));
    if (Array.isArray(closed_deals)) await Relay.applyClosedDeals(db, closed_deals).catch((e) => console.error("[relay] deals:", e.message));
    if (!Array.isArray(quotes)) return res.status(400).json({ error: "quotes array required" });
    if (Array.isArray(specs)) mk.setSpecs(specs);
    const accepted = mk.setQuotes(quotes);
    const result = await engine.processTicks(db).catch((e) => { console.error("[terminal] processTicks:", e.message); return {}; });
    Alerts.check(db).catch((e) => console.error("[alerts]", e.message));
    // Reply tells the bridge what to stream next.
    const want = mk.getWants([...(result.activePairs || []), ...(await Alerts.pairs(db).catch(() => []))]);
    want.scanPairs = await scanPairs(db);
    want.watchTickets = await Relay.watchTickets(db).catch(() => []);
    want.watchOrders = await Relay.watchOrders(db).catch(() => []);
    want.commands = await Relay.claim(db).catch((e) => { console.error("[relay] claim:", e.message); return []; });
    res.json({ accepted, filled: result.filled || 0, closed: result.closed || 0, want });
  }));

  r.post("/catalog", wrap(async (req, res) => {
    const { symbols, reset } = req.body || {};
    if (!Array.isArray(symbols)) return res.status(400).json({ error: "symbols array required" });
    mk.setCatalog(symbols, !!reset);
    res.json({ total: mk.getCatalog().length });
  }));

  r.post("/candles", wrap(async (req, res) => {
    const batch = req.body?.batch;
    if (!Array.isArray(batch) || !batch.length) return res.status(400).json({ error: "batch array required" });
    const rows = [];
    for (const b of batch) {
      if (!PAIR_RE.test(b.pair || "") || !TFS.includes(b.timeframe) || !Array.isArray(b.candles)) continue;
      for (const c of b.candles) {
        const t = new Date(c.time);
        const o = Number(c.open), h = Number(c.high), l = Number(c.low), cl = Number(c.close);
        // a broken candle (zero or non-numeric price, high below low) would poison every indicator and the signal engine: skip it
        if (isNaN(t) || ![o, h, l, cl].every((v) => Number.isFinite(v) && v > 0) || h < Math.max(o, cl) - 1e-9 || l > Math.min(o, cl) + 1e-9) continue;
        rows.push({ pair: b.pair, timeframe: b.timeframe, candle_time: t.toISOString(), open: o, high: h, low: l, close: cl, volume: c.volume ?? null });
      }
    }
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await db.from("market_candles").upsert(rows.slice(i, i + 500), { onConflict: "pair,timeframe,candle_time" });
      if (error) return res.status(500).json({ error: error.message });
    }
    res.json({ ingested: rows.length });
  }));

  return r;
}

function mountTerminal(app, { requireAuth, requireScannerKey }, db = supabaseAdmin) {
  app.use("/api/terminal/ingest", requireScannerKey, ingestRouter(db));
  app.use("/api/terminal", requireAuth, userRouter(db));
  app.use("/api/edge", requireAuth, require("./edge")(db));
  app.use("/api/broker", requireAuth, require("./broker")(db));
}

module.exports = { mountTerminal, userRouter, ingestRouter };
