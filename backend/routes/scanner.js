const express = require("express");
const { supabaseAdmin } = require("../db/supabaseAdmin");
const { runScanForUser } = require("../lib/scannerService");
const { runBacktest } = require("../lib/backtest");

const router = express.Router();

// POST /api/scanner/run  — manually trigger a scan for the logged-in user
router.post("/run", async (req, res) => {
  try {
    const results = await runScanForUser(req.user.id);
    res.json({ results });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// GET /api/scanner/signals?grade=A&limit=50
router.get("/signals", async (req, res) => {
  const userId = req.user.id;
  const { grade, limit = 50 } = req.query;

  let query = supabaseAdmin
    .from("signals")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(Number(limit));

  if (grade) query = query.eq("grade", grade);

  const { data, error } = await query;
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

// GET /api/scanner/stats — how the engine's signals actually ended (win rate / average R by grade)
router.get("/stats", async (req, res) => {
  const { data, error } = await supabaseAdmin.from("signals").select("grade, direction, pair, model, reasoning, created_at").eq("user_id", req.user.id).order("created_at", { ascending: false }).limit(500);
  if (error) return res.status(500).json({ error: error.message });
  const bySession = {}, byPair = {}; const by = {}; const add = (k, r, win) => { const b = (by[k] ||= { signals: 0, closed: 0, wins: 0, losses: 0, totalR: 0, pending: 0, active: 0, missed: 0, expired: 0 }); b.signals++; if (r === "pending") b.pending++; else if (r === "active") b.active++; else if (r === "missed") b.missed = (b.missed || 0) + 1; else if (r === "expired") b.expired = (b.expired || 0) + 1; };
  for (const s of data) {
    const lc = s.reasoning?.lifecycle; if (!lc) continue;
    for (const k of ["ALL", s.grade]) {
      add(k, lc.state);
      if (lc.resultR != null && !["pending", "active", "expired", "invalidated", "missed"].includes(lc.state)) { const b = by[k]; b.closed++; b.totalR += lc.resultR; if (lc.resultR > 0.05) b.wins++; else if (lc.resultR < -0.05) b.losses++; }
    }
  }
  for (const s of data) {
    const lc = s.reasoning?.lifecycle; if (!lc || lc.resultR == null || ["pending", "active", "expired", "invalidated", "missed"].includes(lc.state)) continue;
    for (const [map, key] of [[bySession, s.reasoning?.session?.name || "other"], [byPair, s.pair]]) { const b = (map[key] ||= { closed: 0, totalR: 0, wins: 0 }); b.closed++; b.totalR += lc.resultR; if (lc.resultR > 0.05) b.wins++; }
  }
  const fin = (m) => Object.fromEntries(Object.entries(m).map(([k, b]) => [k, { closed: b.closed, winRate: Number(((b.wins / b.closed) * 100).toFixed(0)), avgR: Number((b.totalR / b.closed).toFixed(2)), totalR: Number(b.totalR.toFixed(2)) }]));
  by.bySession = fin(bySession); by.byPair = fin(byPair);
  for (const b of Object.values(by).filter((x) => x && x.signals != null)) { b.totalR = Number(b.totalR.toFixed(2)); b.avgR = b.closed ? Number((b.totalR / b.closed).toFixed(2)) : null; b.winRate = b.wins + b.losses ? Number(((b.wins / (b.wins + b.losses)) * 100).toFixed(0)) : null; }
  // how each engine's signals actually ended, so the two engines can be compared on real results
  const eng = {};
  for (const s of data) {
    const k = typeof s.model === "string" && s.model.startsWith("classic_") ? "classic" : s.model === "silver_bullet" ? "silverbullet" : "primary", lc = s.reasoning?.lifecycle, b = (eng[k] ||= { signals: 0, closed: 0, wins: 0, losses: 0, totalR: 0, active: 0, pending: 0, missed: 0, expired: 0 });
    b.signals++; if (lc?.state === "active" || lc?.state === "filled") b.active++; else if (lc?.state === "pending") b.pending++; else if (lc?.state === "missed") b.missed++; else if (lc?.state === "expired" || lc?.state === "invalidated") b.expired++;
    if (lc && lc.resultR != null && !["pending", "active", "filled", "expired", "invalidated", "missed"].includes(lc.state)) { b.closed++; b.totalR += lc.resultR; if (lc.resultR > 0.05) b.wins++; else if (lc.resultR < -0.05) b.losses++; }
  }
  for (const b of Object.values(eng)) { b.totalR = Number(b.totalR.toFixed(2)); b.avgR = b.closed ? Number((b.totalR / b.closed).toFixed(2)) : null; b.winRate = b.wins + b.losses ? Number(((b.wins / (b.wins + b.losses)) * 100).toFixed(0)) : null; }
  by.byEngine = eng;
  res.json(by);
});

// POST /api/scanner/backtest { pair, step?, minGrade? } — replay the engine over stored history
router.post("/backtest", async (req, res) => {
  try {
    const pair = String(req.body?.pair || "").trim();
    if (!/^[A-Za-z0-9._#&-]{2,24}$/.test(pair)) throw new Error("Pick a valid symbol.");
    const step = Math.min(Math.max(parseInt(req.body?.step, 10) || 4, 1), 16);
    const minGrade = ["A", "B", "C"].includes(req.body?.minGrade) ? req.body.minGrade : "C";
    const entryFrac = [0, 0.25, 0.5].includes(Number(req.body?.entryFrac)) ? Number(req.body.entryFrac) : 0.5;
    const profile = ["strict", "balanced", "wide"].includes(req.body?.profile) ? req.body.profile : "strict";
    const engine = ["classic", "silverbullet"].includes(req.body?.engine) ? req.body.engine : "primary";
    const costAtr = Math.min(Math.max(Number(req.body?.costAtr), 0), 0.5); res.json(await runBacktest(pair, { step, minGrade, entryFrac, profile, engine, costAtr: Number.isFinite(costAtr) && req.body?.costAtr != null ? costAtr : 0.06 }));
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// PATCH /api/scanner/signals/:id  — mark a signal acted_on / skipped
router.patch("/signals/:id", async (req, res) => {
  const userId = req.user.id;
  const { status } = req.body || {};
  if (!["acted_on", "skipped", "expired", "new"].includes(status)) {
    return res.status(400).json({ error: "Invalid status" });
  }

  const { error } = await supabaseAdmin
    .from("signals")
    .update({ status })
    .eq("id", req.params.id)
    .eq("user_id", userId);

  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

module.exports = router;
