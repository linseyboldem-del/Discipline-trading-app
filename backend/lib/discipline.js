// Edge Score, today's discipline summary and the "Protection Ready" checklist. Pure functions, easy to test.
const G = require("./guardrails");

const WEIGHTS = { plan: 40, rules: 25, risk: 20, journal: 15 };

// trades: rows from the journal (last ~30 days). Returns { score, parts, n } with score null under 3 trades.
function edgeScore(trades, maxRiskPct) {
  const t = (trades || []).filter((x) => x.outcome !== "open");
  const n = t.length;
  const ratio = (arr, fn) => (arr.length ? arr.filter(fn).length / arr.length : null);
  const withPlan = t.filter((x) => x.followed_plan === true || x.followed_plan === false);
  const withRisk = t.filter((x) => x.risk_percent != null);
  const parts = {
    plan: { label: "Followed your plan", weight: WEIGHTS.plan, value: ratio(withPlan, (x) => x.followed_plan === true), n: withPlan.length },
    rules: { label: "Stayed inside the rules", weight: WEIGHTS.rules, value: n ? ratio(t, (x) => !(x.rule_violations || []).length) : null, n },
    risk: { label: "Kept risk in bounds", weight: WEIGHTS.risk, value: ratio(withRisk, (x) => Number(x.risk_percent) <= Number(maxRiskPct || 1) + 0.05), n: withRisk.length },
    journal: { label: "Logged how you felt", weight: WEIGHTS.journal, value: n ? ratio(t, (x) => !!x.emotion_before) : null, n },
  };
  if (n < 3) return { score: null, parts, n };
  let w = 0, s = 0;
  for (const p of Object.values(parts)) if (p.value != null) { w += p.weight; s += p.weight * p.value; }
  return { score: w ? Math.round((s / w) * 100) : null, parts, n };
}

function todaySummary(trades, dayStr) {
  const t = (trades || []).filter((x) => x.trade_date === dayStr);
  const closed = t.filter((x) => x.outcome !== "open");
  const R = (x) => Number(x.realized_r || 0);
  return {
    trades: t.length, open: t.length - closed.length,
    wins: closed.filter((x) => x.outcome === "win").length, losses: closed.filter((x) => x.outcome === "loss").length,
    netR: Number(closed.reduce((s, x) => s + R(x), 0).toFixed(2)),
    followed: t.filter((x) => x.followed_plan === true).length, broke: t.filter((x) => x.followed_plan === false || (x.rule_violations || []).length).length,
    risky: t.filter((x) => ["revenge", "fomo", "tilted", "anxious"].includes(String(x.emotion_before || "").toLowerCase())).length,
  };
}

// the protections that matter, and whether each is switched on
function protection(rules, edge) {
  const e = G.withDefaults(edge), r = rules || {};
  const items = [
    { key: "risk", todo: "Cap your risk per trade", label: "Risk per trade capped", done: Number(r.max_risk_percent) > 0 || Number(e.max_risk_usd) > 0, fix: "/settings" },
    { key: "loss", todo: "Set a daily loss limit", label: "Daily loss limit set", done: Number(r.daily_loss_limit_percent) > 0 || Number(e.daily_loss_usd) > 0, fix: "/settings" },
    { key: "profit", todo: "Set a daily profit stop", label: "Daily profit stop set", done: Number(e.max_daily_profit_percent) > 0 || Number(e.max_daily_profit_usd) > 0, fix: "/guardrails" },
    { key: "lock", todo: "Turn on the hard lock", label: "Hard lock on", done: !!e.hard_lock, fix: "/guardrails" },
    { key: "news", todo: "Turn on the news block", label: "News block on", done: !!e.news_block_enabled, fix: "/guardrails" },
    { key: "window", todo: "Set a trading window", label: "Trading window set", done: Array.isArray(e.windows) && e.windows.length > 0, fix: "/guardrails" },
  ];
  return { done: items.filter((i) => i.done).length, total: items.length, items };
}

module.exports = { edgeScore, todaySummary, protection, WEIGHTS };
