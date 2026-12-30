const express = require("express");
const { supabaseAdmin } = require("../db/supabaseAdmin");
const { loadCandles, userEngineOpts } = require("../lib/scannerService");
const { analyze, biasOf, atrSeries } = require("../lib/detection/engine");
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

// POST /api/ai/overview { pairs: [...] } - one instant, free (no AI call) look at many pairs: trend bias, what the rule engine sees,
// how far price is from the entry, and the latest AI opinion already stored for each pair.
const dirName = (d) => (d === 1 ? "bullish" : d === -1 ? "bearish" : "mixed");
async function overviewOne(pair, engineOpts) {
  const tf = { M15: await loadCandles(pair, "M15", 450), H4: await loadCandles(pair, "H4", 160), D1: await loadCandles(pair, "D1", 70) };
  if (tf.M15.length < 80 || (tf.H4.length < 30 && tf.D1.length < 12)) {
    mk.touchSymbols([pair]); for (const t of ["D1", "H4", "M15"]) mk.touchCandles(pair, t);
    return { pair, ready: false, note: "Not loaded yet. I asked your bridge to fetch its history; scan again in about a minute." };
  }
  const closed = tf.M15.slice(0, -1), atrA = atrSeries(closed), atr = atrA[atrA.length - 1], price = tf.M15[tf.M15.length - 1].close;
  const d1 = tf.D1.length > 12 ? tf.D1.slice(0, -1) : null, h4 = tf.H4.length > 30 ? tf.H4.slice(0, -1) : null;
  const bias = { d1: d1 ? dirName(biasOf(d1, 2).dir) : null, h4: h4 ? dirName(biasOf(h4, 3).dir) : null };
  const e = analyze(pair, tf, engineOpts || {});
  const engine = e.skipped ? { skipped: true, stale: !!e.stale, reason: e.reason, funnel: e.funnel || null } : {
    skipped: false, direction: e.direction, grade: e.grade, state: e.state, model: e.model, session: e.session, score: e.reasoning?.score ?? null,
    entry: e.entry, stopLoss: e.stopLoss, takeProfit: e.takeProfit, plannedRR: e.plannedRR, awayATR: atr ? Number((Math.abs(e.entry - price) / atr).toFixed(1)) : null,
    zone: e.plan?.zone || null, zoneType: e.plan?.zoneType || null, tp1: e.plan?.tp1?.price ?? null, tp2: e.plan?.tp2?.price ?? null, tp3: e.plan?.tp3?.price ?? null,
  };
  return { pair, ready: true, price, atr: atr ?? null, bias, engine, profile: engineOpts?._profile || null };
}
router.post("/overview", wrap(async (req, res) => {
  const pairs = [...new Set((Array.isArray(req.body?.pairs) ? req.body.pairs : []).map((x) => String(x).trim()).filter((p) => /^[A-Za-z0-9._#&-]{2,24}$/.test(p)))].slice(0, 40);
  if (!pairs.length) throw new Error("Pick at least one pair.");
  const engineOpts = await userEngineOpts(req.user.id);
  const rows = new Array(pairs.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, pairs.length) }, async () => {
    while (next < pairs.length) { const i = next++; try { rows[i] = await overviewOne(pairs[i], engineOpts); } catch (e) { rows[i] = { pair: pairs[i], ready: false, note: e.message || String(e) }; } }
  }));
  const { data: ai } = await supabaseAdmin.from("ai_analyses").select("pair, verdict, status, confidence, summary, entry, stop_loss, tp1, tp2, planned_rr, created_at").eq("user_id", req.user.id).in("pair", pairs).neq("status", "error").order("created_at", { ascending: false }).limit(400);
  const lastAi = {}; for (const a of ai || []) if (!lastAi[a.pair]) lastAi[a.pair] = a;
  const rank = { A: 3, B: 2, C: 1 };
  const out = rows.map((r) => ({ ...r, ai: lastAi[r.pair] || null }));
  out.sort((a, b) => (b.engine && !b.engine.skipped ? 100 + (rank[b.engine.grade] || 0) * 10 - Math.min(b.engine.awayATR ?? 9, 9) : 0) - (a.engine && !a.engine.skipped ? 100 + (rank[a.engine.grade] || 0) * 10 - Math.min(a.engine.awayATR ?? 9, 9) : 0));
  res.json({ at: Date.now(), rows: out });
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
