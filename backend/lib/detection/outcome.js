// Replays a stored plan against the candles that came AFTER it was created, so every signal gets a verdict:
//   pending → filled → tp1 / tp2 / tp3 / sl / be  (or expired / invalidated / missed before it ever filled)
// Same conservative rules as the Pine scripts: if a candle touches both the stop and a target, the stop counts first.
const tms = (t) => (typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : Date.parse(t));

// exit: "standard" = partials at TP1/TP2(/TP3) with the stop moved to breakeven after TP1 (what the app does today)
//       "tp2"      = whole position to TP2, original stop, no partials, no breakeven
//       "f15"      = whole position to a fixed 1.5R target, original stop, no breakeven
// Fills, invalidation, "missed" and expiry are identical for every exit, so the three rules are scored on exactly the same trades.
function evaluatePlan({ direction, plan, mssTime, candles, maxFillBars = 32, maxHoldBars = 80, prefilled = false, exit = "standard" }) {
  const dir = direction === "long" || direction === "bullish" ? 1 : -1, E = plan.entryPrice, SL0 = plan.stopLoss, risk = Math.abs(E - SL0);
  const fb = Number(plan.fillBuf) > 0 ? Number(plan.fillBuf) : 0; // limit orders fill only when price trades slightly through the level
  const std = exit === "standard", missPx = plan.missPrice != null ? Number(plan.missPrice) : plan.tp1?.price;
  const tp = std ? [plan.tp1?.price, plan.tp2?.price, plan.tp3?.price] : [exit === "tp2" ? plan.tp2?.price : E + dir * 1.5 * risk], goal = std ? (plan.tp3 ? 3 : 2) : 1;
  const after = candles.filter((c) => tms(c.time) > mssTime);
  let state = prefilled ? "filled" : "pending", fillAt = prefilled ? mssTime : null, stop = SL0, stage = 0, closedAt = null, i0 = -1, bars = 0;
  const hitUp = (c, px) => (dir === 1 ? c.high >= px : c.low <= px), hitSL = (c) => (dir === 1 ? c.low <= stop : c.high >= stop);
  const part = 1 / goal, rOf = (px) => ((px - E) * dir) / risk;
  for (let k = 0; k < after.length; k++) {
    const c = after[k];
    if (state === "pending") {
      bars++;
      if (hitSL(c) && !hitUp(c, E)) { return { state: "invalidated", reason: "stop level traded before the entry filled", closedAt: tms(c.time), resultR: 0 }; }
      if (dir === 1 ? c.low <= E - fb : c.high >= E + fb) { state = "filled"; fillAt = tms(c.time); i0 = k; if (hitSL(c)) return { state: "sl", filledAt: fillAt, closedAt: fillAt, stage: 0, resultR: -1 }; continue; }
      // price reached the first target without ever coming back to the entry: the move is gone, chasing it would be a different trade
      if (hitUp(c, missPx)) return { state: "missed", reason: plan.missPrice != null ? "price ran away from the order block without retesting it" : "price ran to TP1 without retracing to the entry", closedAt: tms(c.time), resultR: 0 };
      if (bars >= maxFillBars) return { state: "expired", reason: "entry never filled in time", closedAt: tms(c.time), resultR: 0 };
      continue;
    }
    // filled: manage
    if (hitSL(c)) { const r = stage === 0 ? -1 : (() => { let rr = 0; for (let q = 1; q <= stage; q++) rr += part * rOf(tp[q - 1]); rr += (1 - stage * part) * rOf(stop); return rr; })(); return { state: stage === 0 ? "sl" : `tp${stage}_stopped`, filledAt: fillAt, closedAt: tms(c.time), stage, resultR: Number(r.toFixed(2)) }; }
    for (let q = stage + 1; q <= goal; q++) { if (hitUp(c, tp[q - 1])) { stage = q; if (std) { if (q === 1) stop = E; else if (q === 2 && goal === 3) stop = tp[0]; } } else break; }
    if (stage >= goal) { let rr = 0; for (let q = 1; q <= goal; q++) rr += part * rOf(tp[q - 1]); return { state: `tp${goal}`, filledAt: fillAt, closedAt: tms(c.time), stage, resultR: Number(rr.toFixed(2)) }; }
    if (k - i0 >= maxHoldBars) { let rr = 0; for (let q = 1; q <= stage; q++) rr += part * rOf(tp[q - 1]); rr += (1 - stage * part) * rOf(c.close); return { state: "time_exit", filledAt: fillAt, closedAt: tms(c.time), stage, resultR: Number(rr.toFixed(2)) }; }
  }
  return state === "pending" ? { state: "pending" } : { state: "filled", filledAt: fillAt, stage };
}
module.exports = { evaluatePlan };
