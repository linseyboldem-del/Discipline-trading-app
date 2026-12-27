const express = require("express");
const { supabaseAdmin } = require("../db/supabaseAdmin");
const { loadCandles } = require("../lib/scannerService");
const { analyzeWithClaude, enabled } = require("../lib/aiAnalyst");
const llm = require("../lib/llm");
const mk = require("../lib/market");

const router = express.Router();
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => res.status(400).json({ error: e.message || String(e) }));

router.get("/status", wrap(async (req, res) => {
  const { data: cfg } = await supabaseAdmin.from("scanner_config").select("pairs, telegram_enabled").eq("user_id", req.user.id).maybeSingle();
  res.json({ configured: enabled(), provider: llm.info().label, model: llm.info().model, mode: process.env.AI_ANALYST_MODE || "candidate", pairs: cfg?.pairs || [], maxPerDay: Number(process.env.AI_MAX_CALLS_PER_DAY) || 40 });
}));

// POST /api/ai/analyze  { pair }  — analyse the chart right now
router.post("/analyze", wrap(async (req, res) => {
  const pair = String(req.body?.pair || "").trim(); if (!pair) throw new Error("pair is required");
  const { data: config } = await supabaseAdmin.from("scanner_config").select("*").eq("user_id", req.user.id).maybeSingle();
  if (!/^[A-Za-z0-9._#&-]{2,24}$/.test(pair)) throw new Error("That does not look like a valid symbol.");
  const tf = { M15: await loadCandles(pair, "M15", 450), H4: await loadCandles(pair, "H4", 160), D1: await loadCandles(pair, "D1", 70) };
  if (tf.M15.length < 80 || (tf.H4.length < 30 && tf.D1.length < 12)) {
    // a symbol the bridge is not streaming yet: ask it to load the history now
    mk.touchSymbols([pair]); for (const t of ["D1", "H4", "M15"]) mk.touchCandles(pair, t);
    return res.json({ skipped: true, reason: `${pair} is not loaded yet. I asked your bridge to fetch its history. Keep the bridge running and press Analyse again in about a minute.` });
  }
  const out = await analyzeWithClaude(req.user.id, pair, tf, { trigger: "manual", config, force: true });
  res.json(out);
}));

// GET /api/ai/analyses?pair=&limit=
router.get("/analyses", wrap(async (req, res) => {
  let q = supabaseAdmin.from("ai_analyses").select("*").eq("user_id", req.user.id).order("created_at", { ascending: false }).limit(Math.min(Number(req.query.limit) || 30, 100));
  if (req.query.pair) q = q.eq("pair", req.query.pair);
  const { data, error } = await q; if (error) throw new Error(error.message);
  res.json(data);
}));

// GET /api/ai/latest — newest valid plan per pair (for the Terminal chart)
router.get("/latest", wrap(async (req, res) => {
  const since = new Date(Date.now() - 12 * 3600 * 1000).toISOString();
  const { data, error } = await supabaseAdmin.from("ai_analyses").select("*").eq("user_id", req.user.id).eq("status", "valid").gte("created_at", since).order("created_at", { ascending: false }).limit(40);
  if (error) throw new Error(error.message);
  const by = {}; for (const a of data) if (!by[a.pair]) by[a.pair] = a;
  res.json(by);
}));

module.exports = router;
