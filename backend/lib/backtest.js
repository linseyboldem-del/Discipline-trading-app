// Replays the live signal engine over stored history, exactly as the scanner would have run it candle by candle,
// then scores every plan with the same outcome rules the live tracker uses. No look-ahead: a plan is only scored on
// candles AFTER the candle on which it was first detected.
const { supabaseAdmin } = require("../db/supabaseAdmin");
const { analyze, TF_SEC } = require("./detection/engine");
const { evaluatePlan } = require("./detection/outcome");
const tms = (t) => (typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : Date.parse(t));

async function loadAll(pair, timeframe, want) {
  let rows = [];
  for (let from = 0; from < want; from += 1000) {
    const { data, error } = await supabaseAdmin.from("market_candles").select("candle_time, open, high, low, close").eq("pair", pair).eq("timeframe", timeframe).order("candle_time", { ascending: false }).range(from, Math.min(from + 999, want - 1));
    if (error) throw new Error(error.message);
    rows = rows.concat(data || []); if ((data || []).length < 1000) break;
  }
  return rows.reverse().map((c) => ({ time: c.candle_time, open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close) }));
}

function summarize(trades) {
  const done = trades.filter((t) => t.filled);
  const sum = (a) => a.reduce((s, t) => s + t.resultR, 0);
  const wins = done.filter((t) => t.resultR > 0.05), losses = done.filter((t) => t.resultR < -0.05);
  const gw = wins.reduce((s, t) => s + t.resultR, 0), gl = Math.abs(losses.reduce((s, t) => s + t.resultR, 0));
  let eq = 0, peak = 0, dd = 0; const curve = [];
  for (const t of done.slice().sort((a, b) => a.closedAt - b.closedAt)) { eq += t.resultR; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); curve.push({ t: t.closedAt, r: Number(eq.toFixed(2)) }); }
  let streak = 0, worst = 0; for (const t of done.slice().sort((a, b) => a.closedAt - b.closedAt)) { if (t.resultR < -0.05) { streak++; worst = Math.max(worst, streak); } else if (t.resultR > 0.05) streak = 0; }
  return {
    signals: trades.length, filled: done.length, notFilled: trades.length - done.length, wins: wins.length, losses: losses.length, breakeven: done.length - wins.length - losses.length,
    winRate: wins.length + losses.length ? Number(((wins.length / (wins.length + losses.length)) * 100).toFixed(1)) : null,
    totalR: Number(sum(done).toFixed(2)), avgR: done.length ? Number((sum(done) / done.length).toFixed(3)) : null,
    profitFactor: gl > 0 ? Number((gw / gl).toFixed(2)) : gw > 0 ? null : 0, maxDrawdownR: Number(dd.toFixed(2)), worstLosingStreak: worst, curve,
  };
}
const group = (trades, key) => { const m = {}; for (const t of trades) (m[key(t)] ||= []).push(t); return Object.fromEntries(Object.entries(m).map(([k, v]) => { const s = summarize(v); delete s.curve; return [k, s]; })); };

async function runBacktest(pair, { step = 4, maxCandles = 3000, minGrade = "C" } = {}) {
  const m15 = await loadAll(pair, "M15", maxCandles), h4 = await loadAll(pair, "H4", 1500), d1 = await loadAll(pair, "D1", 800);
  if (m15.length < 600) throw new Error(`Only ${m15.length} M15 candles stored for ${pair}. Open it in the Terminal or add it to the scanner and let the bridge backfill, then try again.`);
  if (d1.length < 15 && h4.length < 40) throw new Error(`Not enough D1/H4 history for ${pair}.`);
  const rank = { A: 3, B: 2, C: 1 }, tfSec = TF_SEC.M15, seen = new Map();
  let di = 0, hi = 0;
  const t0 = Date.now();
  for (let i = 500; i < m15.length - 2; i += step) {
    const now = tms(m15[i].time);
    while (di < d1.length && tms(d1[di].time) <= now) di++;
    while (hi < h4.length && tms(h4[hi].time) <= now) hi++;
    // analyze() drops the newest candle (it may still be forming), so hand it candle i+1 as that forming one
    const res = analyze(pair, { M15: m15.slice(Math.max(0, i - 440), i + 2), H4: h4.slice(Math.max(0, hi - 160), hi), D1: d1.slice(Math.max(0, di - 70), di) }, { skipStale: true });
    if (res.skipped || (rank[res.grade] || 0) < (rank[minGrade] || 1)) continue;
    const key = String(res.candleTime); if (seen.has(key)) continue; // frozen at first detection, like the live scanner
    seen.set(key, { res, idx: i });
    if (Date.now() - t0 > 40000) break; // keep the request under the host's time limit
  }
  const trades = [];
  for (const { res, idx } of seen.values()) {
    const detectedAt = tms(m15[idx].time);
    const ev = evaluatePlan({ direction: res.direction, plan: res.plan, mssTime: detectedAt, candles: m15.slice(idx + 1), prefilled: res.state === "active" });
    const filled = !["pending", "expired", "invalidated"].includes(ev.state);
    const closed = !["pending", "filled"].includes(ev.state);
    trades.push({ time: detectedAt, direction: res.direction === "bullish" ? "long" : "short", grade: res.grade, session: res.session, state: ev.state, filled, closed, resultR: closed && filled ? ev.resultR : filled ? 0 : 0, closedAt: ev.closedAt || detectedAt, entry: res.entry, stop: res.stopLoss, tp2: res.takeProfit, rr: res.plannedRR, score: res.reasoning?.score });
  }
  const closedTrades = trades.filter((t) => !t.filled || t.closed); // still-running trades are left out of the stats
  const stats = summarize(closedTrades.filter((t) => t.closed || !t.filled));
  return {
    pair, candles: m15.length, from: m15[0].time, to: m15[m15.length - 1].time, step, ms: Date.now() - t0,
    overall: stats, byGrade: group(closedTrades, (t) => t.grade), bySession: group(closedTrades, (t) => t.session), byDirection: group(closedTrades, (t) => t.direction),
    trades: trades.slice().sort((a, b) => b.time - a.time).slice(0, 80),
    caveat: "Past results do not guarantee future results. Entries assume a limit order fills when price touches it; spreads, slippage and commissions are not included.",
  };
}
module.exports = { runBacktest };
