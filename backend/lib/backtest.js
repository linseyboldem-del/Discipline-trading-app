// Replays the live signal engine over stored history, exactly as the scanner would have run it candle by candle,
// then scores every plan with the same outcome rules the live tracker uses. No look-ahead: a plan is only scored on
// candles AFTER the candle on which it was first detected.
const { supabaseAdmin } = require("../db/supabaseAdmin");
const { TF_SEC, KILL } = require("./detection/engine");
const { analyzeWith } = require("./detection");
const { profileOpts } = require("./detection/profiles");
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

// 95% confidence ranges so a lucky streak is never mistaken for an edge
function wilson(w, n) { if (!n) return null; const z = 1.96, p = w / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt((p * (1 - p) + z * z / (4 * n)) / n); return [Number((((c - m) / d) * 100).toFixed(0)), Number((((c + m) / d) * 100).toFixed(0))]; }
function meanCI(xs) { const n = xs.length; if (n < 3) return null; const m = xs.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1)), h = 1.96 * sd / Math.sqrt(n); return [Number((m - h).toFixed(2)), Number((m + h).toFixed(2))]; }

function summarize(trades) {
  const done = trades.filter((t) => t.filled);
  const sum = (a) => a.reduce((s, t) => s + t.resultR, 0);
  const wins = done.filter((t) => t.resultR > 0.05), losses = done.filter((t) => t.resultR < -0.05);
  const gw = wins.reduce((s, t) => s + t.resultR, 0), gl = Math.abs(losses.reduce((s, t) => s + t.resultR, 0));
  let eq = 0, peak = 0, dd = 0; const curve = [];
  for (const t of done.slice().sort((a, b) => a.closedAt - b.closedAt)) { eq += t.resultR; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); curve.push({ t: t.closedAt, r: Number(eq.toFixed(2)) }); }
  let streak = 0, worst = 0; for (const t of done.slice().sort((a, b) => a.closedAt - b.closedAt)) { if (t.resultR < -0.05) { streak++; worst = Math.max(worst, streak); } else if (t.resultR > 0.05) streak = 0; }
  return {
    signals: trades.length, filled: done.length, notFilled: trades.length - done.length, missed: trades.filter((t) => t.state === "missed").length,
    fillRate: trades.length ? Number(((done.length / trades.length) * 100).toFixed(0)) : null, wins: wins.length, losses: losses.length, breakeven: done.length - wins.length - losses.length,
    winRate: wins.length + losses.length ? Number(((wins.length / (wins.length + losses.length)) * 100).toFixed(1)) : null,
    totalR: Number(sum(done).toFixed(2)), avgR: done.length ? Number((sum(done) / done.length).toFixed(3)) : null,
    winRateCI: wilson(wins.length, wins.length + losses.length), avgRCI: meanCI(done.map((t) => t.resultR)),
    profitFactor: gl > 0 ? Number((gw / gl).toFixed(2)) : gw > 0 ? null : 0, maxDrawdownR: Number(dd.toFixed(2)), worstLosingStreak: worst, curve,
  };
}
const group = (trades, key) => { const m = {}; for (const t of trades) (m[key(t)] ||= []).push(t); return Object.fromEntries(Object.entries(m).map(([k, v]) => { const s = summarize(v); delete s.curve; return [k, s]; })); };

async function runBacktest(pair, { step = 4, maxCandles = 15000, minGrade = "C", costAtr = 0.06, entryFrac = 0.5, profile = "strict", engine = "primary" } = {}) {
  const m15 = await loadAll(pair, "M15", maxCandles), h4 = await loadAll(pair, "H4", 3000), d1 = await loadAll(pair, "D1", 1500);
  if (m15.length < 600) throw new Error(`Only ${m15.length} M15 candles stored for ${pair}. Open it in the Terminal or add it to the scanner and let the bridge backfill, then try again.`);
  if (d1.length < 15 && h4.length < 40) throw new Error(`Not enough D1/H4 history for ${pair}.`);
  const rank = { A: 3, B: 2, C: 1 }, tfSec = TF_SEC.M15, seen = new Map();
  let di = 0, hi = 0;
  const t0 = Date.now(); let lastI = 500, truncated = false;
  for (let i = 500; i < m15.length - 2; i += step) {
    if (Date.now() - t0 > 40000) { truncated = true; break; } // keep the request under the host's time limit (and say so in the result)
    lastI = i;
    const now = tms(m15[i].time);
    while (di < d1.length && tms(d1[di].time) <= now) di++;
    while (hi < h4.length && tms(h4[hi].time) <= now) hi++;
    // analyze() drops the newest candle (it may still be forming), so hand it candle i+1 as that forming one
    const res = analyzeWith(engine, pair, { M15: m15.slice(Math.max(0, i - 440), i + 2), H4: h4.slice(Math.max(0, hi - 160), hi), D1: d1.slice(Math.max(0, di - 70), di) }, { ...profileOpts(profile), skipStale: true, entryFrac, ...(engine === "silverbullet" ? { sbValidMin: Math.max(45, step * 15 + 15) } : {}), ...(["ematp", "donchian", "orb", "meanrev"].includes(engine) ? { ruleFresh: Math.max(3, step) } : {}) }); // the Silver Bullet is only valid ~45 min: keep it detectable between replay steps
    if (res.skipped || (rank[res.grade] || 0) < (rank[minGrade] || 1)) continue;
    const key = String(res.candleTime); if (seen.has(key)) continue; // frozen at first detection, like the live scanner
    seen.set(key, { res, idx: i });
  }
  const coverage = Number(Math.min(1, (lastI - 500) / Math.max(1, m15.length - 3 - 500)).toFixed(2)); // share of the history that was replayed
  const trades = [];
  for (const { res, idx } of seen.values()) {
    const detectedAt = tms(m15[idx].time);
    const run = (exit) => evaluatePlan({ direction: res.direction, plan: res.plan, mssTime: detectedAt, candles: m15.slice(idx + 1), prefilled: res.state === "active", exit });
    const ev = run("standard");
    const filled = !["pending", "expired", "invalidated", "missed"].includes(ev.state);
    const closed = !["pending", "filled"].includes(ev.state);
    const isOpen = (e) => ["pending", "filled"].includes(e.state);
    const v = filled && closed ? { tp2: run("tp2"), f15: run("f15") } : null; // the same trade under the two other exit rules
    trades.push({ sbWin: res.reasoning?.sbWindow || null, vGross: v ? { tp2: v.tp2.resultR, f15: v.f15.resultR } : null, vClosed: v ? !isOpen(v.tp2) && !isOpen(v.f15) : false, time: detectedAt, direction: res.direction === "bullish" ? "long" : "short", grade: res.grade, session: res.session, state: ev.state, filled, closed, resultR: closed && filled ? ev.resultR : filled ? 0 : 0, closedAt: ev.closedAt || detectedAt, entry: res.entry, stop: res.stopLoss, tp2: res.takeProfit, rr: res.plannedRR, score: res.reasoning?.score, atr: res.atr, idx, plan: res.plan });
  }
  // Costs: spread + slippage, as a fraction of ATR, charged once per filled trade and converted to R
  for (const t of trades) { const risk = Math.abs(t.entry - t.stop); t.grossR = t.resultR; t.costR = t.filled && risk > 0 && t.atr ? Number(((costAtr * t.atr) / risk).toFixed(3)) : 0; if (t.filled && t.closed) t.resultR = Number((t.grossR - t.costR).toFixed(3)); if (t.vGross) t.vR = { tp2: Number((t.vGross.tp2 - t.costR).toFixed(3)), f15: Number((t.vGross.f15 - t.costR).toFixed(3)) }; }
  const closedTrades = trades.filter((t) => !t.filled || t.closed); // still-running trades are left out of the stats
  const net = closedTrades.filter((t) => t.closed || !t.filled);
  const stats = summarize(net);
  const gross = summarize(net.map((t) => ({ ...t, resultR: t.grossR })));
  // Exit rules on the SAME trades (only trades that are finished under all three rules, so the comparison is like for like)
  const same = net.filter((t) => t.filled && t.closed && t.vClosed && t.vR);
  const exitOf = (pick) => { const x = summarize(same.map((t) => ({ filled: true, resultR: pick(t), closedAt: t.closedAt }))); delete x.curve; return x; };
  const exits = { standard: exitOf((t) => t.resultR), tp2: exitOf((t) => t.vR.tp2), f15: exitOf((t) => t.vR.f15) };
  // one compact row per finished trade, so the page can pool pairs and slice by grade / session / Silver Bullet window: [grade, session, sbWindow, side, R standard, R hold-to-TP2, R fixed 1.5R, half (0 first / 1 second)]
  const mid = (tms(m15[500].time) + tms(m15[Math.min(lastI, m15.length - 1)].time)) / 2, halfOf = (t) => (t.time < mid ? 0 : 1); // first / second half of the replayed history
  const rows = same.map((t) => [t.grade, t.session, t.sbWin, t.direction === "long" ? 1 : -1, t.resultR, t.vR.tp2, t.vR.f15, halfOf(t)]);
  const baseline = randomBaseline(m15, net.filter((t) => t.filled && t.closed), stats.avgR);
  const n = stats.filled, ci = stats.avgRCI;
  const verdict = n < 30 ? { level: "too_few", text: `Only ${n} closed trades. Far too few to say anything. Add history or more pairs.` }
    : ci && ci[0] > 0 && baseline.pValue != null && baseline.pValue < 0.05 ? { level: "promising", text: "Positive after costs, and better than random entries with the same stops and targets. Promising, but confirm on demo before trusting it." }
    : ci && ci[1] < 0 ? { level: "negative", text: "Negative after costs. On this pair the current rules lose money. Do not trade it until it improves." }
    : { level: "unproven", text: "No proven edge yet: the result is within the range that luck alone can produce." };
  return {
    pair, candles: m15.length, from: m15[0].time, to: m15[m15.length - 1].time, step, ms: Date.now() - t0, coverage, truncated, costAtr, entryFrac, profile, engine,
    overall: stats, gross: { totalR: gross.totalR, avgR: gross.avgR, winRate: gross.winRate, profitFactor: gross.profitFactor }, baseline, verdict,
    byGrade: group(closedTrades, (t) => t.grade), bySession: group(closedTrades, (t) => t.session), byDirection: group(closedTrades, (t) => t.direction), byKillZone: group(closedTrades.filter((t) => t.filled), (t) => (KILL.includes(t.session) ? "in kill zone" : "outside kill zones")), bySbWindow: group(closedTrades.filter((t) => t.filled && t.sbWin), (t) => t.sbWin), exits, rows, byHalf: group(closedTrades.filter((t) => t.filled), (t) => (halfOf(t) ? "second half" : "first half")), splitAt: mid,
    rs: net.filter((t) => t.filled && t.closed).map((t) => t.resultR), // every closed trade's R, so pairs can be pooled
    trades: trades.slice().sort((a, b) => b.time - a.time).slice(0, 80).map(({ plan, idx, atr, vGross, vClosed, vR, ...t }) => t),
    caveat: `Past results do not guarantee future results. Results are after an assumed trading cost of ${costAtr} x ATR per trade (spread plus slippage). Entries assume a limit order fills when price trades slightly through it (3% of ATR). "Missed" = price ran to TP1 without ever coming back to the entry.`,
  };
}

// Same stops and targets, but entered at random moments in random directions. If the engine cannot beat this, it has no edge.
function randomBaseline(m15, real, realAvg, pool = 1500) {
  if (real.length < 5) return { poolAvgR: null, pValue: null, note: "Needs at least 5 closed trades." };
  const shapes = real.map((t) => { const E = t.entry, risk = Math.abs(E - t.stop), pl = t.plan, dir = t.direction === "long" ? 1 : -1, m = (x) => (x ? Math.abs(x.price - E) / risk : null); return { pct: risk / E, r1: m(pl.tp1) || 1, r2: m(pl.tp2) || 2, r3: m(pl.tp3), dir }; });
  const avgCost = real.reduce((a, t) => a + t.costR, 0) / real.length;
  let seed = 12345; const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const out = [];
  for (let k = 0; k < pool; k++) {
    const sh = shapes[Math.floor(rnd() * shapes.length)], i = 500 + Math.floor(rnd() * Math.max(1, m15.length - 700)), dir = rnd() < 0.5 ? 1 : -1;
    const E = m15[i].close, risk = E * sh.pct, px = (x) => E + dir * risk * x;
    const plan = { entryPrice: E, stopLoss: px(-1), tp1: { price: px(sh.r1) }, tp2: { price: px(sh.r2) }, ...(sh.r3 ? { tp3: { price: px(sh.r3) } } : {}) };
    const ev = evaluatePlan({ direction: dir === 1 ? "long" : "short", plan, mssTime: tms(m15[i].time), candles: m15.slice(i + 1, i + 400), prefilled: true });
    if (!["pending", "filled"].includes(ev.state)) out.push(ev.resultR - avgCost);
  }
  if (out.length < 50) return { poolAvgR: null, pValue: null, note: "Not enough random samples." };
  const poolAvg = out.reduce((a, b) => a + b, 0) / out.length, n = real.length;
  let ge = 0; const SIMS = 2000;
  for (let q = 0; q < SIMS; q++) { let sum = 0; for (let j = 0; j < n; j++) sum += out[Math.floor(rnd() * out.length)]; if (sum / n >= realAvg) ge++; }
  return { poolAvgR: Number(poolAvg.toFixed(3)), randomTrades: out.length, pValue: Number(((ge + 1) / (SIMS + 1)).toFixed(3)), note: "pValue = chance that random entries with the same stops and targets would do at least as well by luck. Below 0.05 is encouraging." };
}
module.exports = { runBacktest };
