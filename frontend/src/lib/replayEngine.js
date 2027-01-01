// Bar-replay practice broker. Pure functions on a plain, JSON-serialisable "sim" object so the page can
// snapshot it at every bar (step back) and so it can be tested without a browser.
//
// Conventions (all prices are the chart's BID candles):
//   long  entry  = ask = bid + spread      long  exit = bid
//   short entry  = bid                     short exit = ask = bid + spread
// Intra-bar order is unknown, so the rules are deliberately pessimistic:
//   * if a bar reaches both the stop and the target, the STOP is taken
//   * a gap through a level fills at the bar's open, not at the level
//   * an order that fills on a bar can be stopped on that same bar, but its target is not credited on that bar
import { pnlFor, riskPerLot } from "./tradeMath";

const r8 = (x) => Math.round(x * 1e8) / 1e8;

export const createSim = ({ balance = 10000, spread = 0 } = {}) => ({
  start: Number(balance), balance: Number(balance), spread: Number(spread) || 0,
  nextId: 1, orders: [], positions: [], closed: [], curve: [Number(balance)],
});

const askOf = (sim, px) => px + sim.spread;
export const exitPx = (sim, side, bar) => (side === "long" ? bar.close : askOf(sim, bar.close));

export function floating(sim, bar, spec) {
  return sim.positions.reduce((s, p) => s + pnlFor(p.side, p.entry, exitPx(sim, p.side, bar), p.lots, spec), 0);
}
export const equity = (sim, bar, spec) => sim.balance + floating(sim, bar, spec);

function closePos(sim, p, price, time, reason, spec, idx) {
  const part = pnlFor(p.side, p.entry, price, p.lots, spec);
  const pnl = p.realized + part;
  sim.balance = r8(sim.balance + part);
  sim.positions = sim.positions.filter((x) => x.id !== p.id);
  sim.closed.push({
    id: p.id, side: p.side, entry: p.entry, exit: price, lots: p.lots0, sl0: p.sl0, tp0: p.tp0, pnl: r8(pnl),
    r: p.risk0 > 0 ? r8(pnl / p.risk0) : 0, reason, openedTime: p.openedTime, closedTime: time,
    bars: idx != null && p.openedIdx != null ? idx - p.openedIdx : null,
  });
  sim.curve.push(sim.balance);
  return sim.closed[sim.closed.length - 1];
}

function openPos(sim, o, entry, time, idx, spec) {
  const p = {
    id: o.id ?? sim.nextId++, side: o.side, entry, sl: o.sl, tp: o.tp ?? null, sl0: o.sl, tp0: o.tp ?? null,
    lots: o.lots, lots0: o.lots, realized: 0, openedTime: time, openedIdx: idx,
    risk0: o.lots * riskPerLot(entry, o.sl, spec),
  };
  sim.positions.push(p);
  return p;
}

// ---- placing ----------------------------------------------------------------
export function placeOrder(sim, o, bar, spec, idx = null) {
  const long = o.side === "long", s = sim.spread;
  const lots = Number(o.lots);
  if (!(lots > 0) || lots < spec.volume_min - 1e-9) return { error: `Lots must be at least ${spec.volume_min}` };
  if (lots > spec.volume_max + 1e-9) return { error: `Lots above the maximum ${spec.volume_max}` };
  const sl = Number(o.sl);
  if (o.sl === "" || o.sl == null || !isFinite(sl)) return { error: "A stop loss is required" };
  const tp = o.tp === "" || o.tp == null ? null : Number(o.tp);
  if (tp != null && !isFinite(tp)) return { error: "Take profit is not a number" };
  const bid = bar.close, ask = bid + s;
  let entry;
  if (o.type === "market") entry = long ? ask : bid;
  else {
    entry = Number(o.price);
    if (!(entry > 0)) return { error: "Enter the order price" };
    if (o.type === "limit" && (long ? entry >= ask : entry <= bid)) return { error: long ? "A buy limit must be below the current price" : "A sell limit must be above the current price" };
    if (o.type === "stop" && (long ? entry <= ask : entry >= bid)) return { error: long ? "A buy stop must be above the current price" : "A sell stop must be below the current price" };
  }
  if (long ? sl >= entry : sl <= entry) return { error: long ? "Stop must be below the entry" : "Stop must be above the entry" };
  if (tp != null && (long ? tp <= entry : tp >= entry)) return { error: long ? "Target must be above the entry" : "Target must be below the entry" };
  const base = { side: o.side, sl, tp, lots };
  if (o.type === "market") { const p = openPos(sim, base, entry, bar.time, idx, spec); return { ok: true, position: p }; }
  const ord = { id: sim.nextId++, ...base, type: o.type, price: entry, placedTime: bar.time };
  sim.orders.push(ord);
  return { ok: true, order: ord };
}

// ---- managing ---------------------------------------------------------------
export function modify(sim, id, patch, bar, spec) {
  const s = sim.spread;
  const p = sim.positions.find((x) => x.id === id);
  if (p) {
    const long = p.side === "long", ref = long ? bar.close : bar.close + s;
    if (patch.sl !== undefined) {
      const sl = Number(patch.sl); if (!isFinite(sl)) return { error: "Stop is not a number" };
      if (long ? sl >= ref : sl <= ref) return { error: long ? "Stop must be below the current price" : "Stop must be above the current price" };
      p.sl = sl;
    }
    if (patch.tp !== undefined) {
      if (patch.tp === null || patch.tp === "") p.tp = null;
      else { const tp = Number(patch.tp); if (!isFinite(tp)) return { error: "Target is not a number" };
        if (long ? tp <= ref : tp >= ref) return { error: long ? "Target must be above the current price" : "Target must be below the current price" };
        p.tp = tp; }
    }
    return { ok: true };
  }
  const o = sim.orders.find((x) => x.id === id);
  if (!o) return { error: "Order not found" };
  const long = o.side === "long";
  const price = patch.price !== undefined ? Number(patch.price) : o.price;
  const sl = patch.sl !== undefined ? Number(patch.sl) : o.sl;
  const tp = patch.tp !== undefined ? (patch.tp === null || patch.tp === "" ? null : Number(patch.tp)) : o.tp;
  if (!(price > 0) || !isFinite(sl) || (tp != null && !isFinite(tp))) return { error: "Invalid level" };
  if (long ? sl >= price : sl <= price) return { error: long ? "Stop must be below the entry" : "Stop must be above the entry" };
  if (tp != null && (long ? tp <= price : tp >= price)) return { error: long ? "Target must be above the entry" : "Target must be below the entry" };
  const bid = bar.close, ask = bid + s;
  if (o.type === "limit" && (long ? price >= ask : price <= bid)) return { error: "Limit price is on the wrong side of the market" };
  if (o.type === "stop" && (long ? price <= ask : price >= bid)) return { error: "Stop price is on the wrong side of the market" };
  o.price = price; o.sl = sl; o.tp = tp;
  return { ok: true };
}

export function cancelOrder(sim, id) {
  const n = sim.orders.length; sim.orders = sim.orders.filter((o) => o.id !== id);
  return sim.orders.length < n ? { ok: true } : { error: "Order not found" };
}

export function closePosition(sim, id, bar, spec, idx = null) {
  const p = sim.positions.find((x) => x.id === id);
  if (!p) return { error: "Position not found" };
  return { ok: true, trade: closePos(sim, p, exitPx(sim, p.side, bar), bar.time, "manual", spec, idx) };
}
export function closeAll(sim, bar, spec, idx = null) {
  for (const p of [...sim.positions]) closePos(sim, p, exitPx(sim, p.side, bar), bar.time, "manual", spec, idx);
  return { ok: true };
}

export function partialClose(sim, id, fraction, bar, spec) {
  const p = sim.positions.find((x) => x.id === id);
  if (!p) return { error: "Position not found" };
  const step = spec.volume_step || 0.01;
  const lots = r8(Math.floor((p.lots * fraction) / step + 1e-9) * step);
  if (lots < spec.volume_min - 1e-9 || lots >= p.lots - 1e-9) return { error: "Position is too small to split" };
  const part = pnlFor(p.side, p.entry, exitPx(sim, p.side, bar), lots, spec);
  p.lots = r8(p.lots - lots); p.realized = r8(p.realized + part); sim.balance = r8(sim.balance + part);
  return { ok: true, lots, pnl: part };
}
export function breakeven(sim, id, bar, spec) {
  const p = sim.positions.find((x) => x.id === id);
  if (!p) return { error: "Position not found" };
  return modify(sim, id, { sl: p.entry }, bar, spec);
}

// ---- advancing one bar ------------------------------------------------------
function exitHit(sim, p, bar, slOnly) { // slOnly = the position was opened inside this very bar: no gap-at-open test, target not credited
  const s = sim.spread;
  if (p.side === "long") {
    if (!slOnly && bar.open <= p.sl) return { price: bar.open, reason: "stop" };
    if (!slOnly && p.tp != null && bar.open >= p.tp) return { price: bar.open, reason: "target" };
    if (bar.low <= p.sl) return { price: p.sl, reason: "stop" };
    if (!slOnly && p.tp != null && bar.high >= p.tp) return { price: p.tp, reason: "target" };
    return null;
  }
  const oA = bar.open + s, hA = bar.high + s, lA = bar.low + s;
  if (!slOnly && oA >= p.sl) return { price: oA, reason: "stop" };
  if (!slOnly && p.tp != null && oA <= p.tp) return { price: oA, reason: "target" };
  if (hA >= p.sl) return { price: p.sl, reason: "stop" };
  if (!slOnly && p.tp != null && lA <= p.tp) return { price: p.tp, reason: "target" };
  return null;
}
function fillHit(sim, o, bar) {
  const s = sim.spread, long = o.side === "long";
  if (long && o.type === "limit") return bar.low + s <= o.price ? Math.min(o.price, bar.open + s) : null;
  if (long && o.type === "stop") return bar.high + s >= o.price ? Math.max(o.price, bar.open + s) : null;
  if (!long && o.type === "limit") return bar.high >= o.price ? Math.max(o.price, bar.open) : null;
  return bar.low <= o.price ? Math.min(o.price, bar.open) : null;
}

// Call once per NEW bar (the bar that just closed in the replay). Returns what happened, for the log / toasts.
export function stepBar(sim, bar, idx, spec) {
  const events = [];
  for (const p of [...sim.positions]) {
    const ex = exitHit(sim, p, bar, false);
    if (ex) { const t = closePos(sim, p, ex.price, bar.time, ex.reason, spec, idx); events.push({ type: ex.reason, trade: t }); }
  }
  for (const o of [...sim.orders]) {
    const fp = fillHit(sim, o, bar);
    if (fp == null) continue;
    sim.orders = sim.orders.filter((x) => x.id !== o.id);
    const p = openPos(sim, o, fp, bar.time, idx, spec);
    events.push({ type: "filled", position: p });
    const ex = exitHit(sim, p, bar, true); // pessimistic: a stop on the fill bar counts, a target does not
    if (ex) { const t = closePos(sim, p, ex.price, bar.time, ex.reason, spec, idx); events.push({ type: ex.reason, trade: t }); }
  }
  return events;
}

export function stats(sim) {
  const c = sim.closed, n = c.length;
  const wins = c.filter((t) => t.pnl > 0).length;
  const gw = c.filter((t) => t.pnl > 0).reduce((s, t) => s + t.pnl, 0), gl = -c.filter((t) => t.pnl < 0).reduce((s, t) => s + t.pnl, 0);
  const totalR = c.reduce((s, t) => s + t.r, 0);
  let peak = sim.curve[0], dd = 0; for (const v of sim.curve) { peak = Math.max(peak, v); dd = Math.max(dd, peak - v); }
  return {
    trades: n, wins, winRate: n ? wins / n : null, totalR: r8(totalR), avgR: n ? r8(totalR / n) : null,
    pnl: r8(sim.balance - sim.start), pf: gl > 0 ? gw / gl : gw > 0 ? Infinity : null, maxDD: r8(dd), ddPct: peak > 0 ? dd / peak : 0,
  };
}
