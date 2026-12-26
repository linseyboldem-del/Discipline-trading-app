// Terminal API (authenticated user routes) + bridge ingest routes (scanner key).
const express = require("express");
const { supabaseAdmin } = require("../db/supabaseAdmin");
const engine = require("../lib/paperEngine");

const DEFAULT_PAIRS = ["GOLD", "EURUSD", "GBPUSD", "US30Cash", "Nasdaq", "BTCUSD", "GER40Cash"];
const TFS = ["D1", "H4", "H1", "M15", "M5"];
const PAIR_RE = /^[A-Za-z0-9._-]{2,20}$/;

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

function userRouter(db) {
  const r = express.Router();

  r.get("/bootstrap", wrap(async (req, res) => {
    const { data } = await db.from("scanner_config").select("pairs").eq("user_id", req.user.id).maybeSingle();
    const pairs = data?.pairs?.length ? data.pairs : DEFAULT_PAIRS;
    res.json({ pairs, specs: engine.allSpecs(pairs), timeframes: TFS });
  }));

  r.get("/quotes", wrap(async (req, res) => res.json({ quotes: engine.allQuotes() })));

  r.get("/candles", wrap(async (req, res) => {
    const pair = String(req.query.pair || ""), tf = String(req.query.timeframe || "");
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 300, 1), 1000);
    if (!PAIR_RE.test(pair) || !TFS.includes(tf)) return res.status(400).json({ error: "Invalid pair or timeframe" });
    const { data, error } = await db.from("market_candles").select("candle_time,open,high,low,close,volume")
      .eq("pair", pair).eq("timeframe", tf).order("candle_time", { ascending: false }).limit(limit);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ candles: (data || []).reverse() });
  }));

  r.get("/account", wrap(async (req, res) => res.json(await engine.getAccount(db, req.user.id))));

  r.get("/positions", wrap(async (req, res) => {
    const status = req.query.status;
    const statuses = status === "closed" ? ["closed"] : status === "pending" ? ["pending"] : ["open"];
    let q = db.from("paper_positions").select("*").eq("user_id", req.user.id).in("status", statuses);
    q = statuses[0] === "closed" ? q.order("closed_at", { ascending: false }).limit(50) : q.order("created_at", { ascending: false });
    const { data, error } = await q;
    if (error) return res.status(500).json({ error: error.message });
    res.json({ positions: data || [] });
  }));

  r.post("/orders", wrap(async (req, res) => res.status(201).json({ position: await engine.placeOrder(db, req.user.id, req.body || {}) })));
  r.patch("/positions/:id", wrap(async (req, res) => res.json({ position: await engine.modifyLevels(db, req.user.id, req.params.id, req.body || {}) })));
  r.post("/positions/close-all", wrap(async (req, res) => res.json(await engine.closeAll(db, req.user.id))));
  r.post("/positions/:id/close", wrap(async (req, res) => res.json({ position: await engine.closeManual(db, req.user.id, req.params.id) })));
  r.delete("/orders/:id", wrap(async (req, res) => res.json(await engine.cancelPending(db, req.user.id, req.params.id))));

  return r;
}

// Bridge -> backend. Guarded by X-Scanner-Key (same key the scanner bridge already uses).
function ingestRouter(db) {
  const r = express.Router();

  r.post("/ticks", wrap(async (req, res) => {
    const { quotes, specs } = req.body || {};
    if (!Array.isArray(quotes)) return res.status(400).json({ error: "quotes array required" });
    if (Array.isArray(specs)) engine.setSpecs(specs);
    const n = engine.setQuotes(quotes);
    const pairs = quotes.map((q) => q.pair).filter(Boolean);
    const result = await engine.processTicks(db, pairs).catch((e) => { console.error("[terminal] processTicks:", e.message); return {}; });
    res.json({ accepted: n, ...result });
  }));

  r.post("/candles", wrap(async (req, res) => {
    const batch = req.body?.batch;
    if (!Array.isArray(batch) || !batch.length) return res.status(400).json({ error: "batch array required" });
    const rows = [];
    for (const b of batch) {
      if (!PAIR_RE.test(b.pair || "") || !TFS.includes(b.timeframe) || !Array.isArray(b.candles)) continue;
      for (const c of b.candles) {
        const t = new Date(c.time);
        if (isNaN(t)) continue;
        rows.push({ pair: b.pair, timeframe: b.timeframe, candle_time: t.toISOString(), open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume ?? null });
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

// One call from server.js wires everything.
function mountTerminal(app, { requireAuth, requireScannerKey }, db = supabaseAdmin) {
  app.use("/api/terminal/ingest", requireScannerKey, ingestRouter(db));
  app.use("/api/terminal", requireAuth, userRouter(db));
}

module.exports = { mountTerminal, userRouter, ingestRouter };
