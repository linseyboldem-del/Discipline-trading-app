// Pure trading math + rule checks for the paper-trading terminal.
// No database access in here, so it can be unit-tested directly.

// Fallbacks only. The MT5 bridge sends the broker's real contract specs.
const DEFAULT_SPECS = {
  GOLD: { tick_size: 0.01, tick_value: 1, digits: 2, volume_min: 0.01, volume_step: 0.01, volume_max: 50 },
  BTCUSD: { tick_size: 0.01, tick_value: 0.01, digits: 2, volume_min: 0.01, volume_step: 0.01, volume_max: 50 },
  US30Cash: { tick_size: 0.1, tick_value: 0.1, digits: 1, volume_min: 0.1, volume_step: 0.1, volume_max: 500 },
  Nasdaq: { tick_size: 0.1, tick_value: 0.1, digits: 1, volume_min: 0.1, volume_step: 0.1, volume_max: 500 },
  GER40Cash: { tick_size: 0.1, tick_value: 0.1, digits: 1, volume_min: 0.1, volume_step: 0.1, volume_max: 500 },
  USDJPY: { tick_size: 0.001, tick_value: 0.65, digits: 3, volume_min: 0.01, volume_step: 0.01, volume_max: 50 },
};
const FOREX_FALLBACK = { tick_size: 0.00001, tick_value: 1, digits: 5, volume_min: 0.01, volume_step: 0.01, volume_max: 50 };

function getSpec(pair, row) {
  const base = DEFAULT_SPECS[pair] || FOREX_FALLBACK;
  const out = { ...base };
  if (row) for (const k of Object.keys(base)) if (row[k] != null && Number(row[k]) > 0) out[k] = Number(row[k]);
  return out;
}

const dirSign = (d) => (d === "long" ? 1 : -1);
const round = (n, dp) => Math.round(n * 10 ** dp) / 10 ** dp;

// Longs buy at the ask and sell at the bid; shorts the opposite.
const entryFill = (direction, q) => (direction === "long" ? q.ask : q.bid);
const exitFill = (direction, q) => (direction === "long" ? q.bid : q.ask);

function pnlFor(direction, entry, exit, lots, spec) {
  return ((exit - entry) * dirSign(direction) / spec.tick_size) * spec.tick_value * lots;
}

function riskPerLot(entry, sl, spec) {
  return (Math.abs(entry - sl) / spec.tick_size) * spec.tick_value;
}

// Lots so that a stop-out loses ~riskPct of balance, rounded DOWN to the lot step.
function lotsForRisk({ balance, riskPct, entry, sl }, spec) {
  const perLot = riskPerLot(entry, sl, spec);
  if (!(perLot > 0) || !(balance > 0) || !(riskPct > 0)) return { lots: 0, riskAmount: 0, belowMin: false };
  const raw = (balance * riskPct / 100) / perLot;
  const steps = Math.floor(raw / spec.volume_step + 1e-9);
  let lots = round(steps * spec.volume_step, 8);
  const belowMin = lots < spec.volume_min;
  if (belowMin) lots = spec.volume_min;
  if (lots > spec.volume_max) lots = spec.volume_max;
  return { lots, riskAmount: lots * perLot, belowMin };
}

// Same New York kill-zone windows the scanner uses, so rules and signals agree.
function sessionOf(date) {
  try {
    return require("./detection/killzone").getSession(date);
  } catch {
    const h = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hour12: false }).format(date)) % 24;
    if (h >= 20) return "asian";
    if (h >= 2 && h < 5) return "london";
    if (h >= 7 && h < 10) return "ny_am";
    if (h >= 13 && h < 16) return "ny_pm";
    return "other";
  }
}

// Start of the current calendar day in `tz`, as a Date (UTC instant).
function startOfDay(now, tz = "Africa/Nairobi") {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(now).reduce((a, p) => ((a[p.type] = p.value), a), {});
    const localAsUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    const offsetMs = localAsUtc - Math.floor(now.getTime() / 1000) * 1000;
    return new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day) - offsetMs);
  } catch {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  }
}

// Returns an error string, or null when the order's levels make sense.
function validateLevels({ direction, orderType, price, sl, tp }, q) {
  const long = direction === "long";
  if (orderType === "limit") {
    if (long && !(price < q.ask)) return "Buy limit price must be below the current ask";
    if (!long && !(price > q.bid)) return "Sell limit price must be above the current bid";
  }
  if (orderType === "stop") {
    if (long && !(price > q.ask)) return "Buy stop price must be above the current ask";
    if (!long && !(price < q.bid)) return "Sell stop price must be below the current bid";
  }
  if (sl != null && (long ? !(sl < price) : !(sl > price))) return `Stop loss must be ${long ? "below" : "above"} entry for a ${long ? "buy" : "sell"}`;
  if (tp != null && (long ? !(tp > price) : !(tp < price))) return `Take profit must be ${long ? "above" : "below"} entry for a ${long ? "buy" : "sell"}`;
  return null;
}

// Does the quote trigger a stop/target on this open position? Stop wins ties.
function exitTrigger(pos, q) {
  const px = exitFill(pos.direction, q);
  if (pos.stop_loss != null) {
    if (pos.direction === "long" ? px <= pos.stop_loss : px >= pos.stop_loss) return { reason: "sl", price: Number(pos.stop_loss) };
  }
  if (pos.take_profit != null) {
    if (pos.direction === "long" ? px >= pos.take_profit : px <= pos.take_profit) return { reason: "tp", price: Number(pos.take_profit) };
  }
  return null;
}

// Does the quote fill this pending order?
function pendingTriggered(pos, q) {
  const px = entryFill(pos.direction, q);
  const e = Number(pos.entry_price);
  if (pos.order_type === "limit") return pos.direction === "long" ? px <= e : px >= e;
  if (pos.order_type === "stop") return pos.direction === "long" ? px >= e : px <= e;
  return false;
}

const DEFAULT_RULES = {
  max_risk_percent: 1, daily_loss_limit_percent: 3, max_trades_per_day: 3, min_risk_reward: 2,
  allowed_sessions: ["london", "ny_am", "ny_pm"], cooldown_minutes_after_loss: 30,
};

// Hard gate used before every new order. Returns a list of plain-English reasons.
function checkOrderAgainstRules({ rules, balance, startBalance, todayClosed, todayOpenedCount, riskAmount, rr, now, checklistOk, requireChecklist }) {
  const r = { ...DEFAULT_RULES, ...(rules || {}) };
  const reasons = [];
  const riskPct = balance > 0 ? (riskAmount / balance) * 100 : 0;

  if (requireChecklist && !checklistOk) reasons.push("Entry-criteria checklist is not complete");
  if (riskPct > Number(r.max_risk_percent) + 1e-6)
    reasons.push(`Risk ${riskPct.toFixed(2)}% exceeds your max of ${Number(r.max_risk_percent)}%`);
  if (rr == null) reasons.push("Set a take profit so the reward-to-risk can be checked");
  else if (rr + 1e-9 < Number(r.min_risk_reward)) reasons.push(`Reward-to-risk ${rr.toFixed(2)} is below your minimum of ${Number(r.min_risk_reward)}`);
  if (todayOpenedCount >= Number(r.max_trades_per_day)) reasons.push(`Daily trade limit reached (${todayOpenedCount}/${r.max_trades_per_day})`);

  const todayPnl = todayClosed.reduce((s, p) => s + Number(p.pnl || 0), 0);
  const lossLimit = (Number(r.daily_loss_limit_percent) / 100) * startBalance;
  if (todayPnl <= -lossLimit + 1e-9) reasons.push(`Daily loss limit hit (${todayPnl.toFixed(2)} of -${lossLimit.toFixed(2)})`);

  const sess = sessionOf(now);
  if (Array.isArray(r.allowed_sessions) && r.allowed_sessions.length && !r.allowed_sessions.includes(sess))
    reasons.push(`Session "${sess}" is not in your allowed sessions`);

  const lastLoss = todayClosed.filter((p) => Number(p.pnl) < 0).sort((a, b) => new Date(b.closed_at) - new Date(a.closed_at))[0];
  if (lastLoss && Number(r.cooldown_minutes_after_loss) > 0) {
    const mins = (now - new Date(lastLoss.closed_at)) / 60000;
    if (mins < Number(r.cooldown_minutes_after_loss)) reasons.push(`Cooldown after a loss: ${Math.ceil(Number(r.cooldown_minutes_after_loss) - mins)} min left`);
  }
  return reasons;
}

module.exports = {
  DEFAULT_SPECS, DEFAULT_RULES, getSpec, entryFill, exitFill, pnlFor, riskPerLot, lotsForRisk,
  sessionOf, startOfDay, validateLevels, exitTrigger, pendingTriggered, checkOrderAgainstRules, round,
};
