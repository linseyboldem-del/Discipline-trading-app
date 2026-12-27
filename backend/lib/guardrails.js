// Extra guardrails on top of the core rules (risk %, trades/day, daily loss, sessions, cooldown):
// trading windows, news blocks, consecutive-loss stop, weekly loss limit.
const News = require("./news");

const DEFAULT_EDGE = {
  news_block_enabled: true, news_block_minutes: 30, news_impacts: ["high"],
  max_consecutive_losses: 2, weekly_loss_limit_percent: 6, windows: [],
  // v26: daily profit stop, dollar caps, and the hard lock (0 = off)
  max_daily_profit_percent: 0, max_daily_profit_usd: 0, daily_loss_usd: 0, max_risk_usd: 0, hard_lock: false,
};
const withDefaults = (d) => ({ ...DEFAULT_EDGE, ...(d || {}) });

function localParts(date, tz) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short" }).formatToParts(date);
  const g = (t) => p.find((x) => x.type === t)?.value;
  return { h: Number(g("hour")) % 24, m: Number(g("minute")), wd: g("weekday") };
}
const toMin = (s) => { const [h, m] = String(s || "0:0").split(":").map(Number); return (h || 0) * 60 + (m || 0); };

function inWindows(windows, now, tz) {
  if (!Array.isArray(windows) || windows.length === 0) return true;
  const { h, m } = localParts(now, tz);
  const cur = h * 60 + m;
  return windows.some((w) => { const a = toMin(w.start), b = toMin(w.end); return a <= b ? cur >= a && cur < b : cur >= a || cur < b; });
}

function weekStart(now, tz) {
  const { wd } = localParts(now, tz);
  const idx = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(wd);
  return new Date(now.getTime() - Math.max(idx, 0) * 86400000);
}

function consecutiveLosses(todayClosed) {
  const rows = todayClosed.filter((p) => p.opened_at).sort((a, b) => new Date(b.closed_at) - new Date(a.closed_at));
  let n = 0;
  for (const p of rows) { if (Number(p.pnl) < 0) n++; else break; }
  return n;
}

// account-level reasons (not pair specific)
function accountReasons({ edge, now, tz, todayClosed, closedAll, startingCapital, startBalance, startOfDayFn }) {
  const e = withDefaults(edge), out = [];
  const dayBase = Number(startBalance) > 0 ? Number(startBalance) : Number(startingCapital) || 0;
  const todayPnl = (todayClosed || []).reduce((s, p) => s + Number(p.pnl || 0), 0);
  const lossUsd = Number(e.daily_loss_usd);
  if (lossUsd > 0 && todayPnl <= -lossUsd + 1e-9) out.push(`Daily loss limit hit (${todayPnl.toFixed(2)} of -${lossUsd.toFixed(2)} dollar cap)`);
  const tgt = profitTarget(e, dayBase);
  if (tgt != null && todayPnl >= tgt - 1e-9) out.push(`Daily profit target reached (+${todayPnl.toFixed(2)} of +${tgt.toFixed(2)}). Bank it and stop for today`);
  if (!inWindows(e.windows, now, tz))
    out.push(`Outside your trading windows (${e.windows.map((w) => `${w.start}-${w.end}`).join(", ")} ${tz})`);
  const n = consecutiveLosses(todayClosed);
  if (Number(e.max_consecutive_losses) > 0 && n >= Number(e.max_consecutive_losses))
    out.push(`${n} losses in a row today. Stop, then reset in the Sanctuary before anything else`);
  if (Number(e.weekly_loss_limit_percent) > 0) {
    const ws = startOfDayFn ? startOfDayFn(weekStart(now, tz), tz) : weekStart(now, tz);
    const wk = closedAll.filter((p) => p.closed_at && new Date(p.closed_at) >= ws).reduce((s, p) => s + Number(p.pnl || 0), 0);
    const lim = (Number(e.weekly_loss_limit_percent) / 100) * startingCapital;
    if (wk <= -lim + 1e-9) out.push(`Weekly loss limit hit (${wk.toFixed(2)} of -${lim.toFixed(2)})`);
  }
  return out;
}

// the lowest profit target the user set (percent of the day's starting balance, or dollars); null = no profit stop
function profitTarget(e, dayBase) {
  const c = [];
  if (Number(e.max_daily_profit_percent) > 0 && dayBase > 0) c.push((Number(e.max_daily_profit_percent) / 100) * dayBase);
  if (Number(e.max_daily_profit_usd) > 0) c.push(Number(e.max_daily_profit_usd));
  return c.length ? Math.min(...c) : null;
}

// reasons that count as a "limit breach" for the hard lock (not news, windows, sessions or cooldowns: those pass by themselves)
const LIMIT_RE = /^(Daily loss limit|Daily trade limit|Daily profit target|Weekly loss limit|\d+ losses in a row)/;
const isLimitReason = (s) => LIMIT_RE.test(String(s || ""));

// order-level reasons
function orderReasons({ edge, pair, now, riskAmount }) {
  const e = withDefaults(edge), out = [];
  if (Number(e.max_risk_usd) > 0 && Number(riskAmount) > Number(e.max_risk_usd) + 1e-6)
    out.push(`Risk $${Number(riskAmount).toFixed(2)} exceeds your $${Number(e.max_risk_usd).toFixed(2)} per-trade cap`);
  if (e.news_block_enabled) {
    const hit = News.blocking(pair, now.getTime(), Number(e.news_block_minutes), e.news_impacts);
    for (const ev of hit.slice(0, 2)) out.push(`News block: ${ev.currency} ${ev.title} at ${new Date(ev.time).toISOString().slice(11, 16)} UTC (within ${e.news_block_minutes} min)`);
  }
  return out;
}

module.exports = { DEFAULT_EDGE, withDefaults, accountReasons, orderReasons, inWindows, consecutiveLosses, profitTarget, isLimitReason, weekStart };
