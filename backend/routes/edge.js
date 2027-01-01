// "Edge" extras: economic calendar and the Flow-style performance report.
const express = require("express");
const News = require("../lib/news");

function periodStart(period) {
  const d = new Date(); d.setUTCHours(0, 0, 0, 0);
  if (period === "month") d.setUTCDate(d.getUTCDate() - 30);
  else if (period === "quarter") d.setUTCDate(d.getUTCDate() - 90);
  else d.setUTCDate(d.getUTCDate() - 7);
  return d.toISOString().slice(0, 10);
}

const R = (t) => Number(t.realized_r || 0);
function bucket(trades, keyFn) {
  const o = {};
  for (const t of trades) { const k = keyFn(t); if (!k) continue; const b = (o[k] ||= { n: 0, wins: 0, r: 0 }); b.n++; b.r += R(t); if (R(t) > 0) b.wins++; }
  return Object.entries(o).map(([k, b]) => ({ key: k, n: b.n, winPct: Math.round((b.wins / b.n) * 100), totalR: Number(b.r.toFixed(2)), avgR: Number((b.r / b.n).toFixed(2)) }));
}

function buildReport(trades, rules) {
  const closed = trades.filter((t) => t.outcome !== "open");
  const n = closed.length;
  const total = closed.reduce((s, t) => s + R(t), 0);
  const gw = closed.filter((t) => R(t) > 0).reduce((s, t) => s + R(t), 0);
  const gl = Math.abs(closed.filter((t) => R(t) < 0).reduce((s, t) => s + R(t), 0));
  const stats = {
    trades: n, winRate: n ? Math.round((closed.filter((t) => R(t) > 0).length / n) * 100) : 0,
    totalR: Number(total.toFixed(2)), expectancy: n ? Number((total / n).toFixed(2)) : 0,
    profitFactor: gl > 0 ? Number((gw / gl).toFixed(2)) : gw > 0 ? null : 0,
    planFollowed: n ? Math.round((closed.filter((t) => t.followed_plan).length / n) * 100) : 0,
    withViolations: closed.filter((t) => (t.rule_violations || []).length).length,
  };
  const insights = [], actions = [];
  const sess = bucket(closed, (t) => t.session).filter((b) => b.n >= 3).sort((a, b) => b.avgR - a.avgR);
  const pair = bucket(closed, (t) => t.pair).filter((b) => b.n >= 3).sort((a, b) => b.avgR - a.avgR);
  const emo = bucket(closed, (t) => t.emotion_before).filter((b) => b.n >= 3).sort((a, b) => a.avgR - b.avgR);
  const day = bucket(closed, (t) => (t.trade_date ? ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(t.trade_date + "T12:00:00Z").getUTCDay()] : null)).filter((b) => b.n >= 3).sort((a, b) => b.avgR - a.avgR);

  if (sess.length > 1) {
    insights.push({ tone: "good", text: `Best session: ${sess[0].key} (${sess[0].avgR}R average over ${sess[0].n} trades).` });
    const w = sess[sess.length - 1];
    if (w.avgR < 0) { insights.push({ tone: "bad", text: `Worst session: ${w.key} (${w.avgR}R average over ${w.n} trades).` }); actions.push(`Stop trading the ${w.key} session until your numbers there improve.`); }
  }
  if (pair.length > 1) {
    insights.push({ tone: "good", text: `Strongest instrument: ${pair[0].key} (${pair[0].totalR}R total, ${pair[0].winPct}% wins).` });
    const w = pair[pair.length - 1];
    if (w.totalR < 0) { insights.push({ tone: "bad", text: `Weakest instrument: ${w.key} (${w.totalR}R over ${w.n} trades).` }); actions.push(`Drop ${w.key} from your watchlist for now, or trade it at half size.`); }
  }
  if (emo.length && emo[0].avgR < 0) {
    insights.push({ tone: "bad", text: `Entering while "${emo[0].key}" costs you: ${emo[0].avgR}R per trade across ${emo[0].n} trades.` });
    actions.push(`When you notice "${emo[0].key}", go to the Sanctuary and skip the next setup.`);
  }
  if (day.length > 1 && day[day.length - 1].avgR < 0) insights.push({ tone: "warn", text: `${day[day.length - 1].key} is your weakest weekday (${day[day.length - 1].avgR}R average).` });

  const planYes = closed.filter((t) => t.followed_plan), planNo = closed.filter((t) => t.followed_plan === false);
  if (planYes.length >= 3 && planNo.length >= 3) {
    const a = planYes.reduce((s, t) => s + R(t), 0) / planYes.length, b = planNo.reduce((s, t) => s + R(t), 0) / planNo.length;
    insights.push({ tone: a > b ? "good" : "warn", text: `Plan followed: ${a.toFixed(2)}R per trade. Plan broken: ${b.toFixed(2)}R per trade.` });
    if (a > b) actions.push("Your edge is the plan itself. Every off-plan trade is a withdrawal.");
  }
  const viol = closed.filter((t) => (t.rule_violations || []).length);
  if (viol.length) {
    const cost = viol.reduce((s, t) => s + R(t), 0);
    insights.push({ tone: cost < 0 ? "bad" : "warn", text: `${viol.length} trades broke a rule, with a combined result of ${cost.toFixed(2)}R.` });
  }
  // revenge trading: opened within 30 minutes after a loss
  const byTime = closed.filter((t) => t.created_at).sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
  let revenge = 0, revengeR = 0;
  for (let i = 1; i < byTime.length; i++) {
    if (R(byTime[i - 1]) < 0 && new Date(byTime[i].created_at) - new Date(byTime[i - 1].created_at) < 30 * 60000) { revenge++; revengeR += R(byTime[i]); }
  }
  if (revenge >= 2) {
    insights.push({ tone: revengeR < 0 ? "bad" : "warn", text: `${revenge} trades were opened within 30 minutes of a loss (${revengeR.toFixed(2)}R combined). That pattern is revenge trading.` });
    if (revengeR < 0) actions.push("After a loss, take a 30 minute break before you look at a chart again.");
  }
  const perDay = {}; for (const t of closed) if (t.trade_date) perDay[t.trade_date] = (perDay[t.trade_date] || 0) + 1;
  const maxT = Number(rules?.max_trades_per_day) || 3;
  const over = Object.values(perDay).filter((c) => c > maxT).length;
  if (over) { insights.push({ tone: "warn", text: `You exceeded ${maxT} trades on ${over} day(s).` }); actions.push(`Hard stop at ${maxT} trades a day.`); }
  if (stats.expectancy > 0 && stats.winRate < 40) insights.push({ tone: "good", text: "You win less than half the time but still make money. Protect that: do not cut winners early." });
  if (!insights.length) insights.push({ tone: "warn", text: n < 5 ? "Not enough closed trades in this period yet. Keep journaling and this report fills in." : "No standout patterns yet. Keep collecting data." });
  if (!actions.length && n >= 5) actions.push("Keep doing what you are doing, and review again next period.");

  return { stats, insights, actions: actions.slice(0, 4), bySession: sess, byPair: pair, byEmotion: emo };
}

module.exports = function edgeRouter(db) {
  const r = express.Router();
  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => res.status(500).json({ error: e.message || String(e) }));

  r.get("/news", wrap(async (req, res) => {
    const force = req.query.refresh === "1";
    const before = News.state().at;
    const st = await News.ensure(force);
    // tell the page what really happened, so the Refresh button never looks dead
    const retryIn = force && st.at === before ? News.retryInSec() : 0;
    res.json({ events: st.events, error: st.error, fetchedAt: st.at, refreshed: force && st.at !== before && !st.error, throttled: retryIn > 0, retryInSec: retryIn });
  }));

  // Calendar data fetched by the user's own browser (their home connection is not blocked like Render's shared IP).
  r.post("/news/push", wrap(async (req, res) => {
    const raw = req.body?.raw;
    if (!Array.isArray(raw) || raw.length > 3000) return res.status(400).json({ error: "raw must be a list of events" });
    res.json({ ingested: await News.ingest(raw) });
  }));

  r.get("/report", wrap(async (req, res) => {
    const period = ["week", "month", "quarter"].includes(req.query.period) ? req.query.period : "week";
    const since = periodStart(period);
    const [{ data: trades, error }, { data: rules }] = await Promise.all([
      db.from("trades").select("*").eq("user_id", req.user.id).gte("trade_date", since).order("trade_date", { ascending: true }),
      db.from("rules").select("*").eq("user_id", req.user.id).order("updated_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (error) return res.status(500).json({ error: error.message });
    const report = { period, since, ...buildReport(trades || [], rules) };
    // optional written summary when an Anthropic key is configured
    if (process.env.ANTHROPIC_API_KEY && report.stats.trades >= 3) {
      try {
        const Anthropic = require("@anthropic-ai/sdk");
        const msg = await new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }).messages.create({
          model: "claude-sonnet-4-6", max_tokens: 500,
          system: "You are a blunt trading performance coach. Using only the statistics given, write a 120 word summary: what is working, what is costing money, and the one thing to change next period. No predictions, no trade signals, plain text.",
          messages: [{ role: "user", content: JSON.stringify({ period, stats: report.stats, insights: report.insights }) }],
        });
        report.narrative = msg.content?.map((b) => b.text || "").join("").trim();
      } catch (e) { report.narrativeError = e.message; }
    }
    res.json(report);
  }));
  return r;
};
module.exports.buildReport = buildReport;
