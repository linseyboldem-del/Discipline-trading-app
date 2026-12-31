// Paper-trading engine: persistence + fills + rule gate. Orders are simulated
// against the live MT5 bid/ask the bridge pushes. Nothing here touches a broker.
const M = require("./paperMath");

const Mk = require("./market");
const G = require("./guardrails");
const HL = require("./hardLock");
const News = require("./news");
const Relay = require("./relay");
const { setQuotes, setSpecs, getQuote, getSpec, hasSpec, isLive } = Mk;

// ---- context ---------------------------------------------------------------
async function loadContext(db, userId, now = new Date()) {
  const [profile, rules, positions, relay] = await Promise.all([
    db.from("profiles").select("account_size,timezone").eq("id", userId).maybeSingle(),
    db.from("rules").select("*").eq("user_id", userId).order("updated_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("paper_positions").select("*").eq("user_id", userId).in("status", ["pending", "open", "closed"]),
    Relay.resolve(db, userId),
  ]);
  for (const r of [profile, rules, positions]) if (r.error) throw new Error(r.error.message);

  let edge = null;
  try { const r = await db.from("edge_settings").select("data").eq("user_id", userId).maybeSingle(); edge = r?.data?.data || null; } catch { /* table not created yet: defaults */ }
  const start = Number(profile.data?.account_size) || 10000;
  const tz = profile.data?.timezone || "Africa/Nairobi";
  const all = positions.data || [];
  const closed = all.filter((p) => p.status === "closed");
  const open = all.filter((p) => p.status === "open");
  const pending = all.filter((p) => p.status === "pending");
  const balance = relay.active && relay.balance != null ? relay.balance : start + closed.reduce((s, p) => s + Number(p.pnl || 0), 0);

  const dayStart = M.startOfDay(now, tz);
  const todayClosed = closed.filter((p) => p.closed_at && new Date(p.closed_at) >= dayStart);
  const todayOpened = all.filter((p) => p.opened_at && new Date(p.opened_at) >= dayStart);
  const startBalance = balance - todayClosed.reduce((s, p) => s + Number(p.pnl || 0), 0);

  let floating = 0;
  for (const p of open) {
    const q = getQuote(p.pair);
    if (q && hasSpec(p.pair)) floating += M.pnlFor(p.direction, Number(p.entry_price), M.exitFill(p.direction, q), Number(p.lots), getSpec(p.pair));
  }
  if (relay.active && relay.equity != null) floating = relay.equity - relay.balance; // MT5 is the truth for its own account
  return { relay, edge, tz, rules: { ...M.DEFAULT_RULES, ...(rules.data || {}) }, balance, startBalance, floating, equity: relay.active && relay.equity != null ? relay.equity : balance + floating, open, pending, closed, todayClosed, todayOpened, dayStart, startingCapital: relay.active && relay.balance != null ? startBalance : start };
}

async function getAccount(db, userId, now = new Date()) {
  const c = await loadContext(db, userId, now);
  const todayPnl = c.todayClosed.reduce((s, p) => s + Number(p.pnl || 0), 0);
  const ed = G.withDefaults(c.edge);
  const pctLimit = (Number(c.rules.daily_loss_limit_percent) / 100) * c.startBalance;
  const usdLimit = Number(ed.daily_loss_usd) > 0 ? Number(ed.daily_loss_usd) : null;
  const lossLimit = usdLimit != null ? Math.min(pctLimit, usdLimit) : pctLimit;
  const target = G.profitTarget(ed, c.startBalance);
  let violations = [];
  if (todayPnl <= -pctLimit + 1e-9) violations.push("Daily loss limit hit — stop trading for today");
  if (c.todayOpened.length >= Number(c.rules.max_trades_per_day)) violations.push("Daily trade limit used");
  violations.push(...G.accountReasons({ edge: c.edge, now, tz: c.tz, todayClosed: c.todayClosed, closedAll: c.closed, startingCapital: c.startingCapital, startBalance: c.startBalance, startOfDayFn: M.startOfDay }));
  if (c.relay?.blocked) violations.push(c.relay.blocked);
  const hl = await HL.apply(db, userId, { edge: c.edge, now, tz: c.tz, reasons: violations });
  violations = hl.reasons;
  const nx = News.nextHigh(now.getTime(), ed.news_impacts);
  const losses = G.consecutiveLosses(c.todayClosed);
  const ws = G.weekStart(now, c.tz);
  const weekPnl = c.closed.filter((p) => p.closed_at && new Date(p.closed_at) >= M.startOfDay(ws, c.tz)).reduce((s, p) => s + Number(p.pnl || 0), 0);
  return {
    balance: c.balance, equity: c.equity, floating: c.floating, startingCapital: c.startingCapital, startBalance: c.startBalance,
    todayClosedPnl: todayPnl, tradesUsed: c.todayOpened.length, maxTrades: Number(c.rules.max_trades_per_day),
    dailyLossLimit: lossLimit, dailyLossPct: Number(c.rules.daily_loss_limit_percent), dailyLossPctAmount: pctLimit, dailyLossUsd: usdLimit, dailyProfitTarget: target, consecutiveLosses: losses, maxConsecutiveLosses: Number(ed.max_consecutive_losses) || 0,
    weekPnl, weeklyLossLimit: Number(ed.weekly_loss_limit_percent) > 0 ? (Number(ed.weekly_loss_limit_percent) / 100) * c.startingCapital : null,
    hardLock: !!ed.hard_lock, lock: hl.lock,
    maxRiskPct: Number(c.rules.max_risk_percent), maxRiskUsd: Number(ed.max_risk_usd) > 0 ? Number(ed.max_risk_usd) : null, minRR: Number(c.rules.min_risk_reward),
    allowedSessions: c.rules.allowed_sessions, violations, tradingAllowed: violations.length === 0,
    session: M.sessionOf(now),
    execution: c.relay?.active ? { mode: c.relay.live ? "live" : "demo", login: c.relay.account.login, server: c.relay.bridge.server, currency: c.relay.bridge.currency } : { mode: "paper", blocked: c.relay?.blocked || null },
    nextNews: nx ? { title: nx.title, currency: nx.currency, impact: nx.impact, time: nx.time } : null,
    newsBlockMinutes: ed.news_block_enabled ? Number(ed.news_block_minutes) : 0,
  };
}

// ---- journal sync (best effort: never blocks a trade) ----------------------
async function journalOpen(db, pos, now) {
  try {
    // when the order came from a scanner signal, carry the signal into the journal and score plan adherence automatically
    let sig = null;
    if (pos.signal_id) { const { data } = await db.from("signals").select("id, grade, model, direction, entry, stop_loss, take_profit, reasoning").eq("id", pos.signal_id).eq("user_id", pos.user_id).maybeSingle(); sig = data || null; }
    const rr = pos.take_profit != null ? Math.abs(pos.take_profit - pos.entry_price) / Math.abs(pos.entry_price - pos.stop_loss) : null;
    const base = {
      user_id: pos.user_id, trade_date: now.toISOString().slice(0, 10), pair: pos.pair, direction: pos.direction,
      session: M.sessionOf(now), model: sig?.model || "terminal", entry: pos.entry_price, stop_loss: pos.stop_loss, take_profit: pos.take_profit,
      risk_percent: pos.risk_percent != null ? M.round(Number(pos.risk_percent), 2) : null,
      planned_rr: rr != null ? M.round(rr, 2) : null, outcome: "open",
      notes: `Paper trade from Terminal (${pos.lots} lots, ${pos.order_type}).`,
    };
    const extra = {};
    if (sig) {
      const ai = sig.reasoning?.ai, risk = Math.abs(Number(sig.entry) - Number(sig.stop_loss)) || 1;
      const near = (a, b) => Math.abs(Number(a) - Number(b)) <= 0.1 * risk;
      const followed = near(pos.entry_price, sig.entry) && near(pos.stop_loss, sig.stop_loss) && (pos.take_profit == null || Math.abs(Number(pos.take_profit) - Number(sig.take_profit)) <= 0.25 * risk);
      const aiTxt = ai ? `${ai.agreement} (${ai.verdict} ${ai.confidence}%)` : null;
      base.followed_plan = followed;
      base.notes += ` From scanner signal: grade ${sig.grade} ${sig.direction}, plan entry ${sig.entry} / SL ${sig.stop_loss} / TP ${sig.take_profit}${aiTxt ? `, AI ${aiTxt}` : ""}. ${followed ? "Followed the plan." : "Levels differ from the plan."}`;
      Object.assign(extra, { signal_id: sig.id, signal_grade: sig.grade, signal_ai: aiTxt });
    }
    let { data, error } = await db.from("trades").insert({ ...base, ...extra }).select("id").single();
    if (error && sig) ({ data, error } = await db.from("trades").insert(base).select("id").single()); // link columns not created yet: still journal it
    if (error) { console.warn("[terminal] journal insert failed:", error.message); return null; }
    return data.id;
  } catch (e) { console.warn("[terminal] journal insert error:", e.message); return null; }
}
const journalOpenExported = (...a) => journalOpen(...a);
async function journalClose(db, pos) {
  if (!pos.trade_id) return;
  try {
    const r = pos.r_multiple;
    const outcome = r > 0.05 ? "win" : r < -0.05 ? "loss" : "breakeven";
    const { error } = await db.from("trades").update({ outcome, realized_r: r != null ? M.round(r, 2) : null }).eq("id", pos.trade_id);
    if (error) console.warn("[terminal] journal close failed:", error.message);
  } catch (e) { console.warn("[terminal] journal close error:", e.message); }
}

// ---- fills / closes --------------------------------------------------------
async function fillPending(db, pos, price, now) {
  const { data, error } = await db.from("paper_positions")
    .update({ status: "open", entry_price: price, opened_at: now.toISOString() })
    .eq("id", pos.id).eq("status", "pending").select("*").maybeSingle();
  if (error || !data) return null;
  const tradeId = await journalOpen(db, data, now);
  if (tradeId) await db.from("paper_positions").update({ trade_id: tradeId }).eq("id", data.id);
  return { ...data, trade_id: tradeId };
}

async function closePosition(db, pos, price, reason, now = new Date()) {
  const spec = getSpec(pos.pair);
  const pnl = M.round(M.pnlFor(pos.direction, Number(pos.entry_price), price, Number(pos.lots), spec), 2);
  const r = Number(pos.risk_amount) > 0 ? M.round(pnl / Number(pos.risk_amount), 3) : null;
  const { data, error } = await db.from("paper_positions")
    .update({ status: "closed", closed_at: now.toISOString(), close_price: price, pnl, r_multiple: r, close_reason: reason })
    .eq("id", pos.id).eq("status", "open").select("*").maybeSingle();
  if (error || !data) return null;
  await journalClose(db, data);
  return data;
}

// Called for every tick batch from the bridge. Returns the pairs that still have
// active positions so the bridge keeps streaming them.
async function processTicks(db, now = new Date()) {
  const { data, error } = await db.from("paper_positions").select("*").in("status", ["pending", "open"]);
  if (error) throw new Error(error.message);
  let filled = 0, closed = 0;
  const activePairs = new Set();
  for (const p of data || []) {
    activePairs.add(p.pair);
    if (p.relay_state) continue; // MT5 owns fills and exits for relayed positions
    const q = getQuote(p.pair);
    if (!q || !hasSpec(p.pair) || !isLive(p.pair)) continue; // never trade on stale / closed-market prices
    if (p.status === "pending") {
      if (M.pendingTriggered(p, q) && (await fillPending(db, p, Number(p.entry_price), now))) filled++;
    } else {
      const t = M.exitTrigger(p, q);
      if (t && (await closePosition(db, p, t.price, t.reason, now))) closed++;
    }
  }
  return { filled, closed, activePairs: [...activePairs] };
}

// ---- user actions ----------------------------------------------------------
class OrderError extends Error {
  constructor(message, status = 400, reasons) { super(message); this.status = status; this.reasons = reasons; }
}

async function placeOrder(db, userId, input, now = new Date()) {
  const pair = String(input.pair || "");
  const direction = input.direction === "long" || input.direction === "short" ? input.direction : null;
  const orderType = ["market", "limit", "stop"].includes(input.orderType) ? input.orderType : "market";
  if (!/^[A-Za-z0-9._-]{2,20}$/.test(pair)) throw new OrderError("Invalid pair");
  if (!direction) throw new OrderError("direction must be long or short");

  const q = getQuote(pair);
  const st = Mk.quoteState(pair);
  if (st === "closed") throw new OrderError(`${pair} market is closed right now`, 409);
  if (st !== "live") throw new OrderError(`No live price for ${pair}. Is the MT5 bridge running?`, 409);
  if (!hasSpec(pair)) throw new OrderError(`Contract specs for ${pair} have not arrived from the bridge yet. Try again in a few seconds.`, 409);
  const spec = getSpec(pair);

  const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
  const sl = num(input.stopLoss), tp = num(input.takeProfit);
  if (sl == null || !(sl > 0)) throw new OrderError("A stop loss is required on every order");
  if (tp != null && !(tp > 0)) throw new OrderError("Invalid take profit");

  let price;
  if (orderType === "market") price = M.entryFill(direction, q);
  else { price = num(input.price); if (!(price > 0)) throw new OrderError("Enter the price for the pending order"); }

  const levelErr = M.validateLevels({ direction, orderType, price, sl, tp }, q);
  if (levelErr) throw new OrderError(levelErr);

  const ctx = await loadContext(db, userId, now);
  if (ctx.relay?.blocked) throw new OrderError(ctx.relay.blocked, 409);
  // Resting (limit / stop) orders go to MT5 only on a DEMO account for now; a real-money account still takes market orders only.
  if (ctx.relay?.active && orderType !== "market" && ctx.relay.live) throw new OrderError("Limit and stop orders are not sent to a REAL-money MT5 account yet. Use a market order, or use the demo account.", 422);

  let lots = num(input.lots);
  if (!(lots > 0)) {
    const calc = M.lotsForRisk({ balance: ctx.balance, riskPct: num(input.riskPercent) || Number(ctx.rules.max_risk_percent), entry: price, sl }, spec);
    lots = calc.lots;
  }
  const step = spec.volume_step;
  lots = M.round(Math.round(lots / step) * step, 8);
  if (lots < spec.volume_min || lots > spec.volume_max) throw new OrderError(`Lot size must be between ${spec.volume_min} and ${spec.volume_max}`);

  const riskAmount = lots * M.riskPerLot(price, sl, spec);
  const rr = tp != null ? Math.abs(tp - price) / Math.abs(price - sl) : null;

  await News.ensure().catch(() => {});
  const reasons = M.checkOrderAgainstRules({
    rules: ctx.rules, balance: ctx.balance, startBalance: ctx.startBalance, todayClosed: ctx.todayClosed,
    todayOpenedCount: ctx.todayOpened.length + ctx.pending.length, riskAmount, rr, now,
    checklistOk: !!input.checklistOk, requireChecklist: input.requireChecklist !== false,
  });
  reasons.push(...G.accountReasons({ edge: ctx.edge, now, tz: ctx.tz, todayClosed: ctx.todayClosed, closedAll: ctx.closed, startingCapital: ctx.startingCapital, startBalance: ctx.startBalance, startOfDayFn: M.startOfDay }));
  reasons.push(...G.orderReasons({ edge: ctx.edge, pair, now, riskAmount }));
  const locked = await HL.apply(db, userId, { edge: ctx.edge, now, tz: ctx.tz, reasons });
  if (locked.reasons.length) throw new OrderError("Order blocked by your rules", 422, locked.reasons);

  const row = {
    user_id: userId, pair, direction, order_type: orderType, status: orderType === "market" ? "open" : "pending",
    lots, entry_price: price, stop_loss: sl, take_profit: tp, risk_amount: M.round(riskAmount, 2),
    risk_percent: M.round((riskAmount / ctx.balance) * 100, 3), checklist_ok: !!input.checklistOk,
    opened_at: orderType === "market" ? now.toISOString() : null,
  };
  if (ctx.relay?.active) { row.status = "pending"; row.opened_at = null; row.relay_state = "sending"; row.relay_login = String(ctx.relay.account.login); }
  const sigId = typeof input.signalId === "string" && /^[0-9a-f-]{36}$/i.test(input.signalId) ? input.signalId : null;
  let { data, error } = await db.from("paper_positions").insert(sigId ? { ...row, signal_id: sigId } : row).select("*").single();
  if (error && sigId) ({ data, error } = await db.from("paper_positions").insert(row).select("*").single()); // column not created yet
  if (error) throw new OrderError(error.message, 500);

  if (ctx.relay?.active) {
    try {
      const base = { symbol: pair, side: direction === "long" ? "buy" : "sell", volume: lots, sl, tp, comment: String(data.id).slice(0, 8) };
      if (orderType === "market") await Relay.enqueue(db, { userId, positionId: data.id, type: "open", relay: ctx.relay, payload: base });
      else await Relay.enqueue(db, { userId, positionId: data.id, type: "pending_open", relay: ctx.relay, payload: { ...base, order_type: orderType, price } });
    } catch (e) {
      await db.from("paper_positions").update({ status: "cancelled", relay_state: "failed", relay_error: e.message }).eq("id", data.id);
      throw new OrderError("Could not queue the order for MT5: " + e.message, 500);
    }
    return data;
  }

  if (data.status === "open") {
    const tradeId = await journalOpen(db, data, now);
    if (tradeId) { await db.from("paper_positions").update({ trade_id: tradeId }).eq("id", data.id); data.trade_id = tradeId; }
  }
  return data;
}

async function ownPosition(db, userId, id) {
  const { data, error } = await db.from("paper_positions").select("*").eq("id", id).eq("user_id", userId).maybeSingle();
  if (error) throw new OrderError(error.message, 500);
  if (!data) throw new OrderError("Position not found", 404);
  return data;
}

// Move SL/TP (dragging a line on the chart). Stops may tighten but never widen.
async function modifyLevels(db, userId, id, input) {
  const pos = await ownPosition(db, userId, id);
  if (!["open", "pending"].includes(pos.status)) throw new OrderError("Position is not active", 409);
  const num = (v) => (v === null || v === undefined || v === "" ? undefined : Number(v));
  const sl = input.stopLoss !== undefined ? num(input.stopLoss) : Number(pos.stop_loss);
  const tp = input.takeProfit === null ? null : input.takeProfit !== undefined ? num(input.takeProfit) : pos.take_profit != null ? Number(pos.take_profit) : null;
  if (!(sl > 0)) throw new OrderError("A stop loss is required");
  const entry = Number(pos.entry_price);
  const err = M.validateLevels({ direction: pos.direction, orderType: "market", price: entry, sl, tp }, { bid: entry, ask: entry });
  if (err && pos.status === "pending") throw new OrderError(err);
  if (pos.status === "open") {
    const long = pos.direction === "long";
    const widening = long ? sl < Number(pos.stop_loss) - 1e-12 : sl > Number(pos.stop_loss) + 1e-12;
    if (widening) throw new OrderError("You can tighten a stop but not move it further away", 422);
    if (tp != null && (long ? tp <= entry : tp >= entry)) throw new OrderError("Take profit must be beyond entry");
  }
  if (pos.relay_state === "sending" || pos.relay_state === "closing") throw new OrderError("Wait for MT5 to confirm this order first", 409);
  if (pos.status === "pending" && pos.relay_state) throw new OrderError("This order is resting inside MT5. Cancel it and place it again to change its levels.", 409);
  let relay = null;
  if (pos.relay_state && pos.status === "open") {
    relay = await Relay.resolve(db, userId);
    if (!relay.active) throw new OrderError(relay.blocked || "MT5 is not available for this change", 409);
    if (String(relay.account.login) !== String(pos.relay_login)) throw new OrderError("This position belongs to a different MT5 account", 409);
  }
  const { data, error } = await db.from("paper_positions").update({ stop_loss: sl, take_profit: tp }).eq("id", id).eq("user_id", userId).select("*").single();
  if (error) throw new OrderError(error.message, 500);
  if (relay) await Relay.enqueue(db, { userId, positionId: id, type: "modify", relay, payload: { ticket: Number(pos.mt5_ticket), sl, tp, symbol: pos.pair, prev: { sl: Number(pos.stop_loss), tp: pos.take_profit != null ? Number(pos.take_profit) : null } } });
  return data;
}

async function closeManual(db, userId, id, reason = "manual", now = new Date()) {
  const pos = await ownPosition(db, userId, id);
  if (pos.status !== "open") throw new OrderError("Position is not open", 409);
  if (pos.relay_state) return requestRelayClose(db, userId, pos, Number(pos.lots), false);
  const q = getQuote(pos.pair);
  if (!isLive(pos.pair) || !hasSpec(pos.pair)) throw new OrderError(`No live price for ${pos.pair} right now (bridge offline or market closed)`, 409);
  const row = await closePosition(db, pos, M.exitFill(pos.direction, q), reason, now);
  if (!row) throw new OrderError("Position was already closed", 409);
  return row;
}

async function requestRelayClose(db, userId, pos, volume, partial) {
  if (pos.relay_state === "sending") throw new OrderError("Wait for MT5 to confirm this order first", 409);
  if (pos.relay_state === "closing") throw new OrderError("A close is already in progress", 409);
  const relay = await Relay.resolve(db, userId);
  if (!relay.active) throw new OrderError(relay.blocked || "MT5 is not available", 409);
  if (String(relay.account.login) !== String(pos.relay_login)) throw new OrderError("This position belongs to a different MT5 account", 409);
  await db.from("paper_positions").update({ relay_state: "closing", relay_error: null }).eq("id", pos.id).eq("status", "open");
  await Relay.enqueue(db, { userId, positionId: pos.id, type: "close", relay, payload: { ticket: Number(pos.mt5_ticket), symbol: pos.pair, side: pos.direction === "long" ? "buy" : "sell", volume, partial: !!partial } });
  return { ...pos, relay_state: "closing" };
}

// Apply a close that MT5 reports (our own close command, or SL/TP hit, or closed by hand in the terminal).
async function applyRelayClose(db, pos, res, payload) {
  const price = Number(res.price), pnl = M.round(Number(res.profit) || 0, 2);
  if (!(price > 0)) return null;
  const now = new Date();
  const riskAll = Number(pos.risk_amount) || 0;
  if (payload.partial) {
    const lots = Number(pos.lots), part = Number(payload.volume), rest = M.round(lots - part, 8);
    if (!(part > 0) || !(rest > 0)) return null;
    const riskPart = riskAll * (part / lots), rPct = Number(pos.risk_percent) || 0;
    const { data: upd } = await db.from("paper_positions").update({ lots: rest, risk_amount: M.round(riskAll - riskPart, 2), risk_percent: M.round(rPct * (rest / lots), 3), relay_state: "live" }).eq("id", pos.id).eq("status", "open").select("*").maybeSingle();
    if (!upd) return null;
    await db.from("paper_positions").insert({
      user_id: pos.user_id, pair: pos.pair, direction: pos.direction, order_type: pos.order_type, status: "closed", lots: part, entry_price: pos.entry_price,
      stop_loss: pos.stop_loss, take_profit: pos.take_profit, risk_amount: M.round(riskPart, 2), risk_percent: M.round(rPct * (part / lots), 3), checklist_ok: pos.checklist_ok,
      opened_at: null, closed_at: now.toISOString(), close_price: price, pnl, r_multiple: riskPart > 0 ? M.round(pnl / riskPart, 3) : null, close_reason: "manual",
      mt5_ticket: pos.mt5_ticket, relay_login: pos.relay_login,
    });
    return upd;
  }
  const reason = res.reason === "sl" || res.reason === "tp" ? res.reason : "manual";
  const { data } = await db.from("paper_positions").update({
    status: "closed", closed_at: now.toISOString(), close_price: price, pnl, r_multiple: riskAll > 0 ? M.round(pnl / riskAll, 3) : null, close_reason: reason, relay_state: null,
  }).eq("id", pos.id).eq("status", "open").select("*").maybeSingle();
  if (data) await journalClose(db, data);
  return data;
}

async function closeAll(db, userId, now = new Date()) {
  const { data, error } = await db.from("paper_positions").select("*").eq("user_id", userId).eq("status", "open");
  if (error) throw new OrderError(error.message, 500);
  const out = [], skipped = [];
  for (const p of data || []) {
    if (p.relay_state) {
      try { if (p.relay_state === "live") { out.push(await requestRelayClose(db, userId, p, Number(p.lots), false)); } else skipped.push(p.pair); } catch { skipped.push(p.pair); }
      continue;
    }
    const q = getQuote(p.pair);
    if (!isLive(p.pair) || !hasSpec(p.pair)) { skipped.push(p.pair); continue; }
    const row = await closePosition(db, p, M.exitFill(p.direction, q), "exit_all", now);
    if (row) out.push(row);
  }
  return { closed: out.length, skipped };
}

async function cancelPending(db, userId, id) {
  const pos = await ownPosition(db, userId, id);
  if (pos.status !== "pending") throw new OrderError("Order is not pending", 409);
  if (pos.relay_state === "working" && pos.mt5_order) {
    // a resting order inside MT5: ask the bridge to remove it; the position is cancelled once MT5 confirms
    const relay = await Relay.resolve(db, userId);
    if (!relay.active) throw new OrderError(relay.blocked || "MT5 is not available to cancel this order", 409);
    if (String(relay.account.login) !== String(pos.relay_login)) throw new OrderError("This order belongs to a different MT5 account", 409);
    const { data: mark } = await db.from("paper_positions").update({ relay_state: "cancelling" }).eq("id", id).eq("relay_state", "working").select("id").maybeSingle();
    if (!mark) throw new OrderError("This order is already being cancelled", 409);
    await Relay.enqueue(db, { userId, positionId: id, type: "cancel_order", relay, payload: { order: Number(pos.mt5_order), symbol: pos.pair } });
    return { ok: true, pending: true };
  }
  if (pos.relay_state) throw new OrderError("This order is already being sent to MT5 and cannot be cancelled here", 409);
  const { error } = await db.from("paper_positions").update({ status: "cancelled" }).eq("id", id).eq("status", "pending");
  if (error) throw new OrderError(error.message, 500);
  return { ok: true };
}

// Close part of an open position (e.g. take 50% off at 1R). The banked part becomes its own
// closed row; the original keeps running with the remaining lots and proportional risk.
async function closePartial(db, userId, id, fraction = 0.5, now = new Date()) {
  const pos = await ownPosition(db, userId, id);
  if (pos.status !== "open") throw new OrderError("Position is not open", 409);
  if (!isLive(pos.pair) || !hasSpec(pos.pair)) throw new OrderError(`No live price for ${pos.pair} right now`, 409);
  const spec = getSpec(pos.pair);
  if (pos.relay_state) {
    const l = Number(pos.lots), pt = M.round(Math.floor((l * fraction) / spec.volume_step + 1e-9) * spec.volume_step, 8);
    if (pt < spec.volume_min || M.round(l - pt, 8) < spec.volume_min) throw new OrderError("Position is too small to split");
    return { pending: await requestRelayClose(db, userId, pos, pt, true) };
  }
  const lots = Number(pos.lots);
  const part = M.round(Math.floor((lots * fraction) / spec.volume_step + 1e-9) * spec.volume_step, 8);
  const rest = M.round(lots - part, 8);
  if (part < spec.volume_min || rest < spec.volume_min) throw new OrderError("Position is too small to split");
  const px = M.exitFill(pos.direction, getQuote(pos.pair));
  const pnl = M.round(M.pnlFor(pos.direction, Number(pos.entry_price), px, part, spec), 2);
  const riskAll = Number(pos.risk_amount) || 0;
  const riskPart = riskAll * (part / lots);
  const rPct = Number(pos.risk_percent) || 0;
  const { data: upd, error: e1 } = await db.from("paper_positions")
    .update({ lots: rest, risk_amount: M.round(riskAll - riskPart, 2), risk_percent: M.round(rPct * (rest / lots), 3) })
    .eq("id", id).eq("status", "open").eq("lots", pos.lots).select("*").maybeSingle();
  if (e1 || !upd) throw new OrderError("Position changed, try again", 409);
  const row = {
    user_id: userId, pair: pos.pair, direction: pos.direction, order_type: pos.order_type, status: "closed", lots: part,
    entry_price: pos.entry_price, stop_loss: pos.stop_loss, take_profit: pos.take_profit, risk_amount: M.round(riskPart, 2),
    risk_percent: M.round(rPct * (part / lots), 3), checklist_ok: pos.checklist_ok,
    opened_at: null, // keeps a partial from counting as a new trade against the daily limit
    closed_at: now.toISOString(), close_price: px, pnl, r_multiple: riskPart > 0 ? M.round(pnl / riskPart, 3) : null, close_reason: "manual",
  };
  const { data: closedRow, error: e2 } = await db.from("paper_positions").insert(row).select("*").single();
  if (e2) throw new OrderError(e2.message, 500);
  return { closed: closedRow, remaining: upd };
}

// Move the stop to entry (only allowed when that tightens the stop).
async function breakeven(db, userId, id) {
  const pos = await ownPosition(db, userId, id);
  return modifyLevels(db, userId, id, { stopLoss: Number(pos.entry_price) });
}

module.exports = {
  applyRelayClose, journalOpenExported,
  OrderError, getAccount, loadContext, processTicks, placeOrder, modifyLevels, closeManual, closeAll, cancelPending,
  closePartial, breakeven, setQuotes, setSpecs,
};
