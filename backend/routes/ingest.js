const express = require("express");
const { supabaseAdmin } = require("../db/supabaseAdmin");

const router = express.Router();
const TIMEFRAMES = new Set(["M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1", "MN1"]);
const MAX_BATCH = 5000;

// POST /api/scanner/ingest
// body: { pair, timeframe, candles: [{ time, open, high, low, close, volume? }] }
// `time` may be an ISO string or epoch ms; either is normalized to timestamptz.
// Bad rows are skipped and counted (one broken candle must never lose the whole batch or crash the server).
router.post("/", async (req, res) => {
  const { pair, timeframe, candles } = req.body || {};

  if (!pair || !timeframe || !Array.isArray(candles) || candles.length === 0) {
    return res.status(400).json({ error: "pair, timeframe, and a non-empty candles array are required" });
  }
  if (!/^[A-Za-z0-9._-]{2,20}$/.test(String(pair))) return res.status(400).json({ error: "invalid pair" });
  if (!TIMEFRAMES.has(String(timeframe))) return res.status(400).json({ error: `timeframe must be one of ${[...TIMEFRAMES].join(", ")}` });
  if (candles.length > MAX_BATCH) return res.status(413).json({ error: `at most ${MAX_BATCH} candles per request` });

  const rows = []; let skipped = 0;
  for (const c of candles) {
    const t = new Date(c?.time).getTime(), o = Number(c?.open), h = Number(c?.high), l = Number(c?.low), cl = Number(c?.close);
    const ok = Number.isFinite(t) && [o, h, l, cl].every((v) => Number.isFinite(v) && v > 0) && h >= Math.max(o, cl) - 1e-9 && l <= Math.min(o, cl) + 1e-9;
    if (!ok) { skipped++; continue; }
    const vol = Number(c.volume);
    rows.push({ pair: String(pair), timeframe: String(timeframe), candle_time: new Date(t).toISOString(), open: o, high: h, low: l, close: cl, volume: Number.isFinite(vol) ? vol : null });
  }
  if (!rows.length) return res.status(400).json({ error: "no valid candles in the request", skipped });

  const { error } = await supabaseAdmin.from("market_candles").upsert(rows, { onConflict: "pair,timeframe,candle_time" });
  if (error) return res.status(500).json({ error: error.message });

  res.json({ ingested: rows.length, skipped });
});

module.exports = router;
