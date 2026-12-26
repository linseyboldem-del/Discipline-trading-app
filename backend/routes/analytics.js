const express = require("express");
const { supabaseAdmin } = require("../db/supabaseAdmin");

const router = express.Router();

// GET /api/analytics/summary
router.get("/summary", async (req, res) => {
  const userId = req.user.id;

  const { data: trades, error } = await supabaseAdmin
    .from("trades")
    .select("*")
    .eq("user_id", userId)
    .neq("outcome", "open")
    .order("trade_date", { ascending: true });

  if (error) return res.status(500).json({ error: error.message });

  const closed = trades || [];
  const wins = closed.filter((t) => t.outcome === "win");
  const losses = closed.filter((t) => t.outcome === "loss");
  const winRate = closed.length ? (wins.length / closed.length) * 100 : 0;
  const avgR = closed.length
    ? closed.reduce((s, t) => s + Number(t.realized_r || 0), 0) / closed.length
    : 0;

  let equity = 0;
  const equityCurve = closed.map((t) => {
    equity += Number(t.realized_r || 0);
    return { date: t.trade_date, cumulativeR: Number(equity.toFixed(2)) };
  });

  const bySession = {};
  const byModel = {};
  for (const t of closed) {
    const s = (bySession[t.session] ||= { count: 0, wins: 0, totalR: 0 });
    s.count += 1;
    s.totalR += Number(t.realized_r || 0);
    if (t.outcome === "win") s.wins += 1;

    if (t.model) {
      const m = (byModel[t.model] ||= { count: 0, wins: 0, totalR: 0 });
      m.count += 1;
      m.totalR += Number(t.realized_r || 0);
      if (t.outcome === "win") m.wins += 1;
    }
  }

  const violationRate = closed.length
    ? (closed.filter((t) => (t.rule_violations || []).length > 0).length / closed.length) * 100
    : 0;

  // ---- extra statistics for the dashboard ----
  const R = (t) => Number(t.realized_r || 0);
  const grossWin = closed.filter((t) => R(t) > 0).reduce((a, t) => a + R(t), 0);
  const grossLoss = Math.abs(closed.filter((t) => R(t) < 0).reduce((a, t) => a + R(t), 0));
  const profitFactor = grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : grossWin > 0 ? null : 0;
  const winsOnly = closed.filter((t) => R(t) > 0), lossOnly = closed.filter((t) => R(t) < 0);
  const avgWin = winsOnly.length ? grossWin / winsOnly.length : 0;
  const avgLoss = lossOnly.length ? grossLoss / lossOnly.length : 0;
  const bucket = (keyFn) => {
    const out = {};
    for (const t of closed) {
      const k = keyFn(t); if (!k) continue;
      const b = (out[k] ||= { count: 0, wins: 0, totalR: 0 });
      b.count += 1; b.totalR += R(t); if (R(t) > 0) b.wins += 1;
    }
    for (const b of Object.values(out)) b.totalR = Number(b.totalR.toFixed(2));
    return out;
  };
  const byPair = bucket((t) => t.pair);
  const byWeekday = bucket((t) => (t.trade_date ? ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][new Date(t.trade_date + "T12:00:00Z").getUTCDay()] : null));
  const byEmotion = bucket((t) => t.emotion_before);
  const daily = {};
  for (const t of closed) if (t.trade_date) daily[t.trade_date] = Number(((daily[t.trade_date] || 0) + R(t)).toFixed(2));
  let streak = 0;
  for (let i = closed.length - 1; i >= 0; i--) {
    const v = R(closed[i]); if (v === 0) break;
    if (streak === 0) streak = v > 0 ? 1 : -1;
    else if ((v > 0) === (streak > 0)) streak += streak > 0 ? 1 : -1;
    else break;
  }
  const withPlan = closed.filter((t) => t.followed_plan != null);
  const planRate = withPlan.length ? (withPlan.filter((t) => t.followed_plan).length / withPlan.length) * 100 : null;

  res.json({
    profitFactor, avgWinR: Number(avgWin.toFixed(2)), avgLossR: Number(avgLoss.toFixed(2)),
    expectancyR: Number(avgR.toFixed(2)), bestR: closed.length ? Math.max(...closed.map(R)) : 0, worstR: closed.length ? Math.min(...closed.map(R)) : 0,
    streak, planFollowedPercent: planRate == null ? null : Number(planRate.toFixed(0)),
    byPair, byWeekday, byEmotion, daily,
    totalTrades: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRatePercent: Number(winRate.toFixed(1)),
    avgR: Number(avgR.toFixed(2)),
    totalR: Number(equity.toFixed(2)),
    violationRatePercent: Number(violationRate.toFixed(1)),
    equityCurve,
    bySession,
    byModel,
  });
});

module.exports = router;
