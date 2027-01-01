// Signal engine v2 — ONE explicit model, every step testable:
//
//   1. BIAS      D1 + H4 structure and EMA50. Trades against the Daily trend are rejected.
//   2. SWEEP     price takes resting liquidity (equal highs/lows, swing, previous-day high/low) and CLOSES back.
//   3. MSS       within a few candles a close beyond the last internal swing, with displacement.
//   4. ZONE      the Fair Value Gap / Order Block that the displacement left behind (overlap = "unicorn").
//   5. PLAN      LIMIT entry at the middle of the zone. SL beyond the sweep wick + ATR buffer.
//                TP1 = 1R, TP2 = next liquidity pool at >= minRR (or fixed 3R in open air), TP3 = runner.
//   6. GATES     stop too tight/wide, no room to the target, zone already used, plan too old.
//   7. GRADE     points for each independent confluence (max 11): A >= 9, B 7-8, C 5-6, below 5 = no signal.
//
// Only CLOSED candles are used (the newest candle in the database may still be forming, so it is dropped).
const { getSessionFromServerTime } = require("./killzone");

const TF_SEC = { M5: 300, M15: 900, H1: 3600, H4: 14400, D1: 86400 };
const tms = (t) => (typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : Date.parse(t));
const tidy = (n) => (n == null || !isFinite(n) ? n : Number(Number(n).toPrecision(7)));
const KILL = ["london", "ny_am", "ny_pm"];

function atrSeries(c, n = 14) {
  const out = new Array(c.length).fill(null); let prev = null;
  for (let i = 1; i < c.length; i++) {
    const tr = Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close));
    if (i < n) { prev = (prev ?? 0) + tr; if (i === n - 1) { prev /= n; out[i] = prev; } } else { prev = (prev * (n - 1) + tr) / n; out[i] = prev; }
  }
  return out;
}
function emaLast(vals, n) { if (vals.length < n) return null; const k = 2 / (n + 1); let e = vals.slice(0, n).reduce((a, b) => a + b, 0) / n; for (let i = n; i < vals.length; i++) e = vals[i] * k + e * (1 - k); return e; }
// confirmed pivots: candle i is a pivot when it is the extreme of the k candles on each side
function pivots(c, k) {
  const hi = [], lo = [];
  for (let i = k; i < c.length - k; i++) {
    let h = true, l = true;
    for (let j = i - k; j <= i + k; j++) { if (j === i) continue; if (c[j].high > c[i].high || (j < i && c[j].high === c[i].high)) h = false; if (c[j].low < c[i].low || (j < i && c[j].low === c[i].low)) l = false; }
    if (h) hi.push({ i, price: c[i].high }); if (l) lo.push({ i, price: c[i].low });
  }
  return { hi, lo };
}
function structure(c, k) {
  const p = pivots(c, k), H = p.hi.slice(-2), L = p.lo.slice(-2);
  if (H.length < 2 || L.length < 2) return "ranging";
  if (H[1].price > H[0].price && L[1].price > L[0].price) return "bullish";
  if (H[1].price < H[0].price && L[1].price < L[0].price) return "bearish";
  return "ranging";
}
// +1 / -1 / 0: structure and the 50 EMA must agree, otherwise the timeframe is "mixed" and gives no bias
function biasOf(c, k) {
  if (!c || c.length < 30) return { dir: 0, structure: "unknown", ema: null, note: "not enough candles" };
  const st = structure(c, k), e = emaLast(c.map((x) => x.close), 50), close = c[c.length - 1].close, emaDir = e == null ? 0 : close > e ? 1 : -1;
  const stDir = st === "bullish" ? 1 : st === "bearish" ? -1 : 0;
  const dir = stDir !== 0 && stDir === emaDir ? stDir : 0;
  return { dir, structure: st, ema: e, emaDir, note: `${st} structure, close ${emaDir > 0 ? "above" : emaDir < 0 ? "below" : "at"} EMA50` };
}

// every liquidity pool on the entry timeframe: swing highs/lows, equal highs/lows, previous-day high/low
function buildPools(c, atr, d1) {
  const p = pivots(c, 3), pools = [], tol = atr * 0.12;
  const add = (side, price, kind, i) => pools.push({ side, price, kind, i });
  for (const h of p.hi) add("buy", h.price, "swing", h.i);
  for (const l of p.lo) add("sell", l.price, "swing", l.i);
  for (const [arr, side] of [[p.hi, "buy"], [p.lo, "sell"]]) for (let a = 0; a < arr.length; a++) for (let b = a + 1; b < arr.length; b++) if (Math.abs(arr[a].price - arr[b].price) <= tol && arr[b].i - arr[a].i >= 3) { const pr = side === "buy" ? Math.max(arr[a].price, arr[b].price) : Math.min(arr[a].price, arr[b].price); add(side, pr, "equal", arr[b].i); }
  if (d1 && d1.length >= 2) { const y = d1[d1.length - 1]; add("buy", y.high, "pdh", -1); add("sell", y.low, "pdl", -1); }
  return pools;
}
const unbrokenSince = (c, from, to, price, side) => { for (let j = from; j <= to; j++) if (side === "buy" ? c[j].close > price : c[j].close < price) return false; return true; };

function findFvgs(c, from, to, dir, atr) { // dir -1 bearish gap (short setups), +1 bullish gap
  const out = [];
  for (let i = Math.max(from, 1); i <= Math.min(to, c.length - 2); i++) {
    const a = c[i - 1], b = c[i + 1];
    if (dir === -1 && a.low > b.high && a.low - b.high >= atr * 0.1) out.push({ kind: "fvg", lo: b.high, hi: a.low, i });
    if (dir === 1 && a.high < b.low && b.low - a.high >= atr * 0.1) out.push({ kind: "fvg", lo: a.high, hi: b.low, i });
  }
  return out;
}
function findOb(c, ext, dir) { // last candle of the opposite colour at the start of the displacement leg
  for (let j = ext; j >= Math.max(0, ext - 5); j--) {
    const x = c[j]; if (dir === -1 && x.close > x.open) return { kind: "ob", lo: x.low, hi: x.high, i: j }; if (dir === 1 && x.close < x.open) return { kind: "ob", lo: x.low, hi: x.high, i: j };
  }
  return null;
}

// Try to build one complete setup for `dir` (-1 = short after a buy-side sweep, +1 = long after a sell-side sweep)
function buildSetups(ctx, dir) {
  const { c, atr, pools, n, o, fun } = ctx, last = n - 1, A = atr[last], res = [];
  const sweptSide = dir === -1 ? "buy" : "sell";
  for (const pool of pools) {
    if (pool.side !== sweptSide) continue;
    for (let j = last - 1; j >= Math.max(last - o.sweepWin, 6); j--) {
      if (pool.i >= 0 && pool.i > j - 3) continue;
      const wick = dir === -1 ? c[j].high > pool.price : c[j].low < pool.price; if (!wick) continue;
      if (pool.i >= 0 && !unbrokenSince(c, pool.i + 1, j - 1, pool.price, pool.side)) continue; // liquidity was already taken before
      fun.sweeps++;
      let r = -1; for (let q = j; q <= Math.min(j + o.reclaim - 1, last); q++) if (dir === -1 ? c[q].close < pool.price : c[q].close > pool.price) { r = q; break; }
      if (r < 0) continue;
      fun.reclaimed++;
      let ext = j, extPx = dir === -1 ? c[j].high : c[j].low; for (let q = j; q <= r; q++) { const v = dir === -1 ? c[q].high : c[q].low; if (dir === -1 ? v > extPx : v < extPx) { extPx = v; ext = q; } }
      // MSS: close beyond the last internal swing that formed before the sweep extreme
      const piv = pivots(c.slice(0, ext + 1), 2), ref = (dir === -1 ? piv.lo : piv.hi).filter((x) => x.i < ext && x.i >= ext - 30).slice(-1)[0]; if (!ref) continue;
      let m = -1; for (let q = ext + 1; q <= Math.min(ext + o.mssMax, last); q++) { if (dir === -1 ? c[q].high > extPx : c[q].low < extPx) { break; } if (dir === -1 ? c[q].close < ref.price : c[q].close > ref.price) { m = q; break; } }
      if (m < 0) continue;
      fun.mss++;
      let big = 0, strong = false; for (let q = ext + 1; q <= m; q++) { const rg = c[q].high - c[q].low, bd = Math.abs(c[q].close - c[q].open); if (rg > big) big = rg; if (bd >= A * 0.9 && (dir === -1 ? c[q].close < c[q].open : c[q].close > c[q].open)) strong = true; }
      const disp = strong || big >= A * 1.3;
      // zone left by the displacement
      const fvgs = findFvgs(c, ext, m + 1, dir, A).filter((g) => (dir === -1 ? c.slice(g.i + 2).every((x) => x.close <= g.hi) : c.slice(g.i + 2).every((x) => x.close >= g.lo)));
      const fvg = fvgs.sort((a, b) => b.hi - b.lo - (a.hi - a.lo))[0] || null, ob = findOb(c, ext, dir);
      if (!fvg && !ob) continue;
      if (!fvg && !disp) continue; // an order block alone needs a strong displacement
      fun.zones++;
      let zone, unicorn = false, brk = null, confl = false;
      // top tier: a TRUE unicorn = breaker block overlapping a still-open FVG from the displacement leg (the overlap is the zone)
      if (!o.classic) {
        const b = findBreaker(c, ref, ext, m, dir, last);
        if (b) { fun.ucBreakers = (fun.ucBreakers || 0) + 1; let bestOv = null; for (const g of fvgs) { const ov = Math.min(g.hi, b.hi) - Math.max(g.lo, b.lo); if (ov >= A * 0.1 && (!bestOv || ov > bestOv.ov)) bestOv = { g, ov }; }
          if (bestOv) { fun.ucOverlap = (fun.ucOverlap || 0) + 1; brk = b; unicorn = true; zone = { lo: Math.max(bestOv.g.lo, b.lo), hi: Math.min(bestOv.g.hi, b.hi), type: "Breaker + FVG (unicorn)" }; } }
      }
      if (!zone) {
        if (fvg && ob && fvg.lo <= ob.hi && ob.lo <= fvg.hi && Math.min(fvg.hi, ob.hi) - Math.max(fvg.lo, ob.lo) >= A * 0.1) { zone = { lo: Math.max(fvg.lo, ob.lo), hi: Math.min(fvg.hi, ob.hi), type: "FVG + OB overlap" }; if (o.classic) unicorn = true; else confl = true; }
        else if (fvg) zone = { lo: fvg.lo, hi: fvg.hi, type: "Fair Value Gap" }; else zone = { lo: ob.lo, hi: ob.hi, type: "Order Block" };
      }
      if (zone.hi - zone.lo > A * 2.5) zone = dir === -1 ? { ...zone, hi: zone.lo + A * 2.5 } : { ...zone, lo: zone.hi - A * 2.5 }; // oversized zone: keep the part nearest price
      // entry placement: 0 = nearest edge of the zone (fills most often), 0.25, 0.5 = middle (default), 1 = far edge
      const fr = Math.min(Math.max(Number.isFinite(Number(o.entryFrac)) ? Number(o.entryFrac) : 0.5, 0), 1);
      const entry = dir === -1 ? zone.lo + fr * (zone.hi - zone.lo) : zone.hi - fr * (zone.hi - zone.lo);
      // plan levels
      const buf = Math.max(A * o.slBuf, 0), edge = brk ? (dir === -1 ? brk.hi : brk.lo) : (dir === -1 ? zone.hi : zone.lo), slRaw = dir === -1 ? Math.max(extPx, edge) + buf : Math.min(extPx, edge) - buf;
      let risk = Math.abs(slRaw - entry), sl = slRaw;
      if (risk < A * o.minRisk) { risk = A * o.minRisk; sl = entry - dir * risk; }
      if (risk > A * o.maxRisk) { res.push({ rejected: `stop too wide (${(risk / A).toFixed(1)} ATR)` }); continue; }
      if (o.classic && entry === c[last].close) continue;
      fun.planned++;
      // has price already been through the plan since the MSS?
      let fillIdx = -1, dead = null; const fb = A * 0.03; // a limit order only counts as filled when price trades slightly THROUGH it
      for (let q = m + 1; q <= last; q++) {
        const hitSL = dir === -1 ? c[q].high >= sl : c[q].low <= sl;
        if (fillIdx < 0) { if (hitSL) { dead = "stop level hit before the entry filled"; break; } if (dir === -1 ? c[q].close > zone.hi + A * 0.05 : c[q].close < zone.lo - A * 0.05) { dead = "closed through the zone before filling"; break; } if (dir === -1 ? c[q].high >= entry + fb : c[q].low <= entry - fb) fillIdx = q; else if (dir === -1 ? c[q].low <= entry - risk : c[q].high >= entry + risk) { dead = "price already ran to 1R without coming back to the entry (missed move)"; break; } }
        if (fillIdx >= 0) { if (hitSL) { dead = "stopped out after the fill"; break; } if (dir === -1 ? c[q].low <= entry - risk : c[q].high >= entry + risk) { dead = "TP1 already reached — setup used"; break; } }
      }
      if (dead) { res.push({ rejected: dead }); continue; }
      if (last - m > o.validBars) { res.push({ rejected: "plan is too old" }); continue; }
      const state = fillIdx >= 0 ? (last - fillIdx <= 3 ? "active" : null) : "pending";
      if (!state) { res.push({ rejected: "filled earlier and running — not a new entry" }); continue; }
      if (state === "pending" && Math.abs(entry - c[last].close) > A * o.maxAway) { res.push({ rejected: "price is too far from the entry zone" }); continue; }
      // ENTRY MODE. Resting LIMIT order at the zone while price has not touched it. Once price HAS touched it (state "active") the
      // limit price is history: the only way in is MARKET at the current price, so reprice honestly (risk and RR recomputed from there)
      // and refuse to chase a trade that already ran away or is cutting through the zone without reacting.
      let entryMode = "limit", limitPrice = null, entryNote = "", ent = entry, rsk = risk;
      if (state === "active" && !o.classic) {
        const px = c[last].close, fm = ((px - entry) * dir) / risk, mRisk = Math.abs(px - sl);
        if (fm > o.chaseR) { res.push({ rejected: `price already ran ${fm.toFixed(1)}R from the entry: do not chase` }); continue; }
        if (fm < -0.5) { res.push({ rejected: "price is pushing through the zone without reacting" }); continue; }
        if (mRisk < A * o.minRisk || mRisk > A * o.maxRisk) { res.push({ rejected: `market entry risk ${(mRisk / A).toFixed(1)} ATR is outside ${o.minRisk}-${o.maxRisk} ATR` }); continue; }
        limitPrice = entry; ent = px; rsk = mRisk; entryMode = "market";
        entryNote = `Price already touched the limit level ${entry}. Enter at market (about ${px}); risk and targets are recalculated from there.`;
      }
      fun.alive++;
      res.push({ dir, pool, sweepIdx: ext, reclaimIdx: r, extPx, ref, mssIdx: m, disp, zone, unicorn, confl, brk, fvg: !!fvg || !!brk, ob: !!ob, entry: ent, sl, risk: rsk, state, fillIdx, entryMode, limitPrice, entryNote });
    }
  }
  return res;
}

// BREAKER BLOCK (ICT): the order block at the start of the swept leg that price has now CLOSED THROUGH, so it flips polarity.
//   short: the last DOWN candle before the up-leg that got swept (a bullish OB) closed below -> bearish breaker
//   long : the last UP candle before the down-leg that got swept (a bearish OB) closed above -> bullish breaker
function findBreaker(c, ref, ext, m, dir, last) {
  let brk = null;
  for (let q = Math.min(ref.i + 2, ext - 1); q >= Math.max(0, ref.i - 3); q--) { const x = c[q]; if (dir === -1 ? x.close < x.open : x.close > x.open) { brk = { lo: x.low, hi: x.high, i: q }; break; } }
  if (!brk) return null;
  for (let q = ext + 1; q <= Math.min(m + 1, last); q++) if (dir === -1 ? c[q].close < brk.lo : c[q].close > brk.hi) return brk;
  return null;
}

// ── Model 2: TREND PULLBACK (no sweep needed) ───────────────────────────────────────────────────────────────
// With the Daily/H4 trend: price breaks the last swing with displacement (a BOS), leaves a Fair Value Gap / order block,
// then we wait with a limit order in that zone. Stop beyond the origin of the leg, targets = next liquidity, same lifecycle gates.
function buildPullbacks(ctx, dir) {
  const { c, atr, n, o, fun } = ctx, last = n - 1, A = atr[last], res = [];
  const piv = pivots(c, 2), refs = dir === 1 ? piv.hi : piv.lo;
  for (let q = last - 1; q >= Math.max(last - o.pbWin, 14); q--) {
    const ref = refs.filter((x) => x.i <= q - 3 && x.i >= q - 30).slice(-1)[0]; if (!ref) continue;
    if (dir === 1 ? c[q].close <= ref.price : c[q].close >= ref.price) continue;
    let first = true; for (let j = ref.i + 1; j < q; j++) if (dir === 1 ? c[j].close > ref.price : c[j].close < ref.price) { first = false; break; }
    if (!first) continue;
    fun.pbBreaks++;
    let org = q; for (let j = q; j >= Math.max(0, q - 10); j--) if (dir === 1 ? c[j].low < c[org].low : c[j].high > c[org].high) org = j;
    let top = dir === 1 ? -Infinity : Infinity; for (let j = q; j <= Math.min(q + 2, last); j++) top = dir === 1 ? Math.max(top, c[j].high) : Math.min(top, c[j].low);
    const leg = dir === 1 ? top - c[org].low : c[org].high - top; if (leg < A * o.pbLeg) continue;
    let strong = false; for (let j = org + 1; j <= q; j++) if (Math.abs(c[j].close - c[j].open) >= A * 0.9 && (dir === 1 ? c[j].close > c[j].open : c[j].close < c[j].open)) strong = true;
    const disp = strong || leg >= A * 2.5;
    const fvgs = findFvgs(c, org, q + 1, dir, A).filter((g) => (dir === -1 ? c.slice(g.i + 2).every((x) => x.close <= g.hi) : c.slice(g.i + 2).every((x) => x.close >= g.lo)));
    const fvg = fvgs.sort((a, b) => b.hi - b.lo - (a.hi - a.lo))[0] || null, ob = findOb(c, org, dir);
    if (!fvg && !ob) continue; if (!fvg && !disp) continue;
    fun.pbZones++;
    let zone, unicorn = false;
    if (fvg && ob && fvg.lo <= ob.hi && ob.lo <= fvg.hi && Math.min(fvg.hi, ob.hi) - Math.max(fvg.lo, ob.lo) >= A * 0.1) { zone = { lo: Math.max(fvg.lo, ob.lo), hi: Math.min(fvg.hi, ob.hi), type: "FVG + OB overlap" }; unicorn = true; }
    else if (fvg) zone = { lo: fvg.lo, hi: fvg.hi, type: "Fair Value Gap" }; else zone = { lo: ob.lo, hi: ob.hi, type: "Order Block" };
    if (zone.hi - zone.lo > A * 2.5) zone = dir === -1 ? { ...zone, hi: zone.lo + A * 2.5 } : { ...zone, lo: zone.hi - A * 2.5 };
    const fr = Math.min(Math.max(Number.isFinite(Number(o.entryFrac)) ? Number(o.entryFrac) : 0.5, 0), 1);
    const entry = dir === -1 ? zone.lo + fr * (zone.hi - zone.lo) : zone.hi - fr * (zone.hi - zone.lo);
    const buf = Math.max(A * o.slBuf, 0), orgPx = dir === 1 ? c[org].low : c[org].high;
    let sl = dir === 1 ? Math.min(orgPx, zone.lo) - buf : Math.max(orgPx, zone.hi) + buf, risk = Math.abs(sl - entry);
    if (risk > A * o.maxRisk) { sl = dir === 1 ? zone.lo - buf : zone.hi + buf; risk = Math.abs(sl - entry); }
    if (risk < A * o.minRisk) { risk = A * o.minRisk; sl = entry - dir * risk; }
    if (risk > A * o.maxRisk) { res.push({ rejected: `stop too wide (${(risk / A).toFixed(1)} ATR)` }); continue; }
    if (entry === c[last].close) continue;
    let fillIdx = -1, dead = null; const fb = A * 0.03;
    for (let k = q + 1; k <= last; k++) {
      const hitSL = dir === -1 ? c[k].high >= sl : c[k].low <= sl;
      if (fillIdx < 0) { if (hitSL) { dead = "stop level hit before the entry filled"; break; } if (dir === -1 ? c[k].close > zone.hi + A * 0.05 : c[k].close < zone.lo - A * 0.05) { dead = "closed through the zone before filling"; break; } if (dir === -1 ? c[k].high >= entry + fb : c[k].low <= entry - fb) fillIdx = k; else if (dir === -1 ? c[k].low <= entry - risk : c[k].high >= entry + risk) { dead = "price already ran to 1R without coming back to the entry (missed move)"; break; } }
      if (fillIdx >= 0) { if (hitSL) { dead = "stopped out after the fill"; break; } if (dir === -1 ? c[k].low <= entry - risk : c[k].high >= entry + risk) { dead = "TP1 already reached — setup used"; break; } }
    }
    if (dead) { res.push({ rejected: dead }); continue; }
    if (last - q > o.validBars) { res.push({ rejected: "plan is too old" }); continue; }
    const state = fillIdx >= 0 ? (last - fillIdx <= 3 ? "active" : null) : "pending";
    if (!state) { res.push({ rejected: "filled earlier and running — not a new entry" }); continue; }
    if (state === "pending" && Math.abs(entry - c[last].close) > A * o.maxAway) { res.push({ rejected: "price is too far from the entry zone" }); continue; }
    fun.pbAlive++;
    res.push({ model: "pullback", dir, pool: { i: -999, kind: "bos", price: ref.price, side: dir === 1 ? "buy" : "sell" }, sweepIdx: org, reclaimIdx: q, extPx: orgPx, ref, mssIdx: q, disp, zone, unicorn, fvg: !!fvg, ob: !!ob, entry, sl, risk, state, fillIdx });
  }
  return res;
}

function gradeOfPullback(ctx, s, tg, biasInfo) {
  const minScore = ctx.o.minScore ?? 5, { c } = ctx, pts = []; let score = 0;
  const add = (p, t) => { score += p; pts.push(`+${p} ${t}`); };
  add(s.disp ? 2 : 1, s.disp ? "break of structure with strong displacement" : "break of structure (weak displacement)");
  if (s.brk) add(3, "breaker block overlapping a fair value gap (true unicorn)"); else if (s.unicorn || s.confl) add(2, "FVG and order block overlap (unicorn zone)"); else add(1, `${s.zone.type} left by the impulse`);
  if (biasInfo.d1 === s.dir) add(2, "Daily trend agrees"); if (biasInfo.h4 === s.dir) add(1, "H4 trend agrees");
  if (biasInfo.discount) add(1, s.dir === 1 ? "entry in the discount half of the H4 range" : "entry in the premium half of the H4 range");
  const sess = getSessionFromServerTime(new Date(tms(c[s.mssIdx].time)));
  if (KILL.includes(sess)) add(1, `break inside the ${sess.replace("_", " ").toUpperCase()} kill zone`);
  if (tg.tp2.rr >= 3) add(1, `target ${tg.tp2.rr.toFixed(1)}R away`);
  const grade = score >= 7 ? "B" : score >= minScore ? "C" : null; // continuation entries are capped at B: they carry no sweep
  return { score, grade, pts, session: sess };
}

// ── Model 3: SILVER BULLET (ICT) ────────────────────────────────────────────────────────────────────────────
// A time-boxed FVG entry. Three one-hour windows a day (New York time): 03-04 London, 10-11 NY AM, 14-15 NY PM.
//   1. DISPLACEMENT inside the window: a strong candle that also breaks the recent internal swing, leaving a Fair Value Gap.
//   2. ENTRY       limit order in that FVG (entryFrac: 0 = edge, 0.5 = consequent encroachment / middle).
//   3. STOP        beyond the displacement leg (the candle before the gap), plus an ATR buffer.
//   4. TARGET      the next opposing liquidity (shared targets()), TP1 = 1R.
//   5. EXTRA       a liquidity sweep just before the move scores a point; trading with the Daily / H4 trend scores more.
// Candle times are broker server time = New York + 7 h (see killzone.js), so NY hour = server hour - 7.
const SB_WINDOWS = [[3, 4, "London Silver Bullet (03-04 NY)"], [10, 11, "NY AM Silver Bullet (10-11 NY)"], [14, 15, "NY PM Silver Bullet (14-15 NY)"]];
const sbWindow = (t) => { const h = (new Date(tms(t)).getUTCHours() - 7 + 24) % 24; const w = SB_WINDOWS.find(([a, b]) => h >= a && h < b); return w ? w[2] : null; };

// shared plan lifecycle for FVG-entry models: has price already been through the plan since the setup candle?
// opts.missPx: the price that counts as "the move ran away" instead of 1R (order-block retests have tiny risk, so 1R is far too close to the current price)
function planLifecycle(ctx, dir, zone, entry, sl, risk, startIdx, opts = {}) {
  const { c, atr, n, o } = ctx, last = n - 1, A = atr[last], fb = A * 0.03;
  let fillIdx = -1;
  for (let q = startIdx + 1; q <= last; q++) {
    const hitSL = dir === -1 ? c[q].high >= sl : c[q].low <= sl;
    if (fillIdx < 0) {
      if (hitSL) return { rejected: "stop level hit before the entry filled" };
      if (dir === -1 ? c[q].close > zone.hi + A * 0.05 : c[q].close < zone.lo - A * 0.05) return { rejected: "closed through the zone before filling" };
      if (dir === -1 ? c[q].high >= entry + fb : c[q].low <= entry - fb) fillIdx = q;
      else if (opts.missPx != null ? (dir === -1 ? c[q].low <= opts.missPx : c[q].high >= opts.missPx) : (dir === -1 ? c[q].low <= entry - risk : c[q].high >= entry + risk)) return { rejected: opts.missPx != null ? "price extended well beyond the impulse without retesting the block" : "price ran to 1R without coming back to the entry" };
    }
    if (fillIdx >= 0) { if (hitSL) return { rejected: "stopped out after the fill" }; if (dir === -1 ? c[q].low <= entry - risk : c[q].high >= entry + risk) return { rejected: "TP1 already reached: setup used" }; }
  }
  const state = fillIdx >= 0 ? (last - fillIdx <= 3 ? "active" : null) : "pending";
  if (!state) return { rejected: "filled earlier and running: not a new entry" };
  if (state === "pending" && Math.abs(entry - c[last].close) > A * o.maxAway) return { rejected: "price is too far from the entry zone" };
  let mode = "limit", limitPrice = null, note = "", ent = entry, rsk = risk;
  if (state === "active" && !o.classic) {
    const px = c[last].close, fm = ((px - entry) * dir) / risk, mRisk = Math.abs(px - sl);
    if (fm > o.chaseR) return { rejected: `price already ran ${fm.toFixed(1)}R from the entry: do not chase` };
    if (fm < -0.5) return { rejected: "price is pushing through the zone without reacting" };
    if (mRisk < A * o.minRisk || mRisk > A * o.maxRisk) return { rejected: `market entry risk ${(mRisk / A).toFixed(1)} ATR is outside ${o.minRisk}-${o.maxRisk} ATR` };
    mode = "market"; limitPrice = entry; ent = px; rsk = mRisk; note = `Price already touched the limit level ${entry}. Enter at market (about ${px}); risk and targets are recalculated from there.`;
  }
  return { state, fillIdx, entry: ent, risk: rsk, entryMode: mode, limitPrice, entryNote: note };
}

function buildSilverBullets(ctx, dir) {
  const { c, atr, n, o, fun, pools } = ctx, last = n - 1, A = atr[last], res = [];
  const barSec = (tms(c[last].time) - tms(c[last - 1].time)) / 1000 || 900, maxAge = Math.max(3, Math.ceil((o.sbValidMin * 60) / barSec));
  for (let i = last - 1; i >= Math.max(last - maxAge - 1, 8); i--) {
    const win = sbWindow(c[i + 1].time); if (!win) continue;                       // the gap must COMPLETE inside a window
    const a = c[i - 1], b = c[i + 1], m = c[i];
    const gap = dir === 1 ? (a.high < b.low ? { lo: a.high, hi: b.low } : null) : (a.low > b.high ? { lo: b.high, hi: a.low } : null);
    if (!gap || gap.hi - gap.lo < A * 0.1) continue;
    if (dir === 1 ? m.close <= m.open : m.close >= m.open) continue;
    const body = Math.abs(m.close - m.open); if (body < A * o.sbBody) continue;   // displacement: a real candle, not drift
    const prior = c.slice(i - 6, i), brokeLvl = dir === 1 ? Math.max(...prior.map((x) => x.high)) : Math.min(...prior.map((x) => x.low));
    if (dir === 1 ? m.close <= brokeLvl : m.close >= brokeLvl) continue;           // and it must break the recent internal swing
    fun.sbGaps = (fun.sbGaps || 0) + 1;
    if (c.slice(i + 2).some((x) => (dir === 1 ? x.close < gap.lo : x.close > gap.hi))) { res.push({ rejected: "the gap was closed through" }); continue; } // gap already invalidated
    // optional liquidity sweep just before the move: a pool taken by a wick that closed back
    let sw = null; const need = dir === 1 ? "sell" : "buy";
    for (const p of pools) { if (p.side !== need) continue; for (let q = Math.max(0, i - 14); q <= i; q++) if (dir === 1 ? (c[q].low < p.price && c[q].close > p.price) : (c[q].high > p.price && c[q].close < p.price)) { sw = { pool: p, idx: q }; break; } if (sw) break; }
    const zone = { lo: gap.lo, hi: gap.hi, type: "Fair Value Gap (Silver Bullet)" };
    if (zone.hi - zone.lo > A * 2.5) { if (dir === -1) zone.hi = zone.lo + A * 2.5; else zone.lo = zone.hi - A * 2.5; }
    const fr = Math.min(Math.max(Number.isFinite(Number(o.entryFrac)) ? Number(o.entryFrac) : 0.5, 0), 1);
    const entry = dir === -1 ? zone.lo + fr * (zone.hi - zone.lo) : zone.hi - fr * (zone.hi - zone.lo);
    const buf = Math.max(A * o.slBuf, 0), legExt = dir === 1 ? Math.min(a.low, m.low) : Math.max(a.high, m.high);
    let sl = dir === 1 ? legExt - buf : legExt + buf, risk = Math.abs(sl - entry);
    if (risk < A * o.minRisk) { risk = A * o.minRisk; sl = entry - dir * risk; }
    if (risk > A * o.maxRisk) { res.push({ rejected: `stop too wide (${(risk / A).toFixed(1)} ATR)` }); continue; }
    fun.planned++;
    const lc = planLifecycle(ctx, dir, zone, entry, sl, risk, i + 1);
    if (lc.rejected) { res.push({ rejected: lc.rejected }); continue; }
    fun.alive++;
    const pool = sw ? sw.pool : { i: -999, kind: "bos", price: brokeLvl, side: dir === 1 ? "buy" : "sell" };
    res.push({ model: "sb", sbWindow: win, swept: !!sw, dir, pool, sweepIdx: sw ? sw.idx : i, reclaimIdx: sw ? sw.idx : i, extPx: sw ? (dir === 1 ? c[sw.idx].low : c[sw.idx].high) : brokeLvl, ref: { price: brokeLvl, i: i - 1 },
      mssIdx: i, disp: body >= A * 1.0, zone, unicorn: false, confl: false, brk: null, fvg: true, ob: false, entry: lc.entry, sl, risk: lc.risk, state: lc.state, fillIdx: lc.fillIdx, entryMode: lc.entryMode, limitPrice: lc.limitPrice, entryNote: lc.entryNote });
  }
  return res;
}

function gradeOfSB(ctx, s, tg, biasInfo) {
  const minScore = ctx.o.minScore ?? 5, { c } = ctx, pts = []; let score = 0;
  const add = (p, t) => { score += p; pts.push(`+${p} ${t}`); };
  add(2, `${s.sbWindow}: displacement leaves a fair value gap`);
  add(s.disp ? 2 : 1, s.disp ? "strong displacement candle breaking the recent swing" : "displacement candle breaking the recent swing");
  if (s.swept) add(2, `${s.dir === 1 ? "sell-side" : "buy-side"} liquidity swept just before the move`);
  if (biasInfo.d1 === s.dir) add(2, "Daily trend agrees"); if (biasInfo.h4 === s.dir) add(1, "H4 trend agrees");
  if (biasInfo.discount) add(1, s.dir === 1 ? "entry in the discount half of the H4 range" : "entry in the premium half of the H4 range");
  if (tg.tp2.rr >= 3) add(1, `target ${tg.tp2.rr.toFixed(1)}R away`);
  const grade = score >= 8 ? "A" : score >= 6 ? "B" : score >= minScore ? "C" : null; // max 10
  return { score, grade, pts, session: getSessionFromServerTime(new Date(tms(c[s.mssIdx].time))) };
}

// ── shared helpers for the two newest models ────────────────────────────────────────────────────────────────
// Zone from the open FVGs and an order block. prefer "ob" keeps the order block as the zone (an FVG only narrows it when they overlap).
function pickZone(ctx, dir, fvgs, ob, prefer) {
  const A = ctx.atr[ctx.n - 1], fvg = fvgs.slice().sort((a, b) => (b.hi - b.lo) - (a.hi - a.lo))[0] || null;
  if (!fvg && !ob) return null;
  const overlap = fvg && ob && fvg.lo <= ob.hi && ob.lo <= fvg.hi && Math.min(fvg.hi, ob.hi) - Math.max(fvg.lo, ob.lo) >= A * 0.1;
  let zone, confl = false;
  if (overlap) { zone = { lo: Math.max(fvg.lo, ob.lo), hi: Math.min(fvg.hi, ob.hi), type: "FVG + OB overlap" }; confl = true; }
  else if (prefer === "ob" && ob) zone = { lo: ob.lo, hi: ob.hi, type: "Order Block" };
  else if (fvg) zone = { lo: fvg.lo, hi: fvg.hi, type: "Fair Value Gap" };
  else zone = { lo: ob.lo, hi: ob.hi, type: "Order Block" };
  if (zone.hi - zone.lo > A * 2.5) zone = dir === -1 ? { ...zone, hi: zone.lo + A * 2.5 } : { ...zone, lo: zone.hi - A * 2.5 }; // oversized zone: keep the part nearest price
  return { zone, confl, fvg, ob };
}
const openFvgs = (c, list, dir) => list.filter((g) => (dir === -1 ? c.slice(g.i + 2).every((x) => x.close <= g.hi) : c.slice(g.i + 2).every((x) => x.close >= g.lo)));
// entry inside the zone (entryFrac), stop beyond `extPx` or the far zone edge plus an ATR buffer, clamped to the risk limits
function planLevels(ctx, dir, zone, extPx) {
  const { atr, n, o } = ctx, A = atr[n - 1], fr = Math.min(Math.max(Number.isFinite(Number(o.entryFrac)) ? Number(o.entryFrac) : 0.5, 0), 1);
  const entry = dir === -1 ? zone.lo + fr * (zone.hi - zone.lo) : zone.hi - fr * (zone.hi - zone.lo);
  const buf = Math.max(A * o.slBuf, 0), edge = dir === -1 ? zone.hi : zone.lo, slRaw = dir === -1 ? Math.max(extPx, edge) + buf : Math.min(extPx, edge) - buf;
  let risk = Math.abs(slRaw - entry), sl = slRaw;
  if (risk < A * o.minRisk) { risk = A * o.minRisk; sl = entry - dir * risk; }
  if (risk > A * o.maxRisk) return { rejected: `stop too wide (${(risk / A).toFixed(1)} ATR)` };
  return { entry, sl, risk };
}

// ── Model 4: ASIAN RANGE SWEEP AT THE LONDON OPEN ───────────────────────────────────────────────────────────
// The Tokyo session (New York 19:00-02:00) builds a range with stops resting above its high and below its low. In the London
// window (NY 02:00-08:00) price often raids one side, closes back inside and runs to the other side.
//   1. RANGE    high / low of the Asian session that just ended (at least 16 candles, 1.5 to 20 ATR tall)
//   2. RAID     the first London candle whose wick takes one side, then a close back inside the range within `reclaim` candles
//   3. CONFIRM  within 6 candles of the raid a real candle closes beyond the raid candle's low (short) / high (long): the raid is over
//   4. ZONE     fair value gap / order block left by the turn (the raid candle is usually the order block). Limit entry per entryFrac
//   5. STOP     beyond the raid extreme plus an ATR buffer.  TARGET: the opposite side of the Asian range (and beyond), via targets()
const nyHour = (t) => (new Date(tms(t)).getUTCHours() - 7 + 24) % 24; // server time = New York + 7h
const isAsiaHour = (h) => h >= 19 || h < 2;
const isLondonWin = (h) => h >= 2 && h < 8;
function asianRange(c, j) {
  let k = j; while (k >= 0 && isLondonWin(nyHour(c[k].time))) k--;
  if (k < 0 || !isAsiaHour(nyHour(c[k].time))) return null;
  const end = k; let hi = -Infinity, lo = Infinity, hiI = -1, loI = -1, s = k;
  while (s >= 0 && isAsiaHour(nyHour(c[s].time))) { if (c[s].high > hi) { hi = c[s].high; hiI = s; } if (c[s].low < lo) { lo = c[s].low; loI = s; } s--; }
  return { hi, lo, hiI, loI, start: s + 1, end, cnt: end - s };
}
function buildAsian(ctx, dir) {
  const { c, atr, n, o, fun } = ctx, last = n - 1, A = atr[last], res = [], done = new Set();
  for (let j = last - 1; j >= Math.max(last - o.asWin - 40, 20); j--) {   // find each London window in view once; its Asian range is the session before it
    if (!isLondonWin(nyHour(c[j].time))) continue;
    const R = asianRange(c, j); if (!R || R.cnt < 16 || done.has(R.end)) continue; done.add(R.end);
    const height = R.hi - R.lo; if (height < A * o.asMinRange || height > A * o.asMaxRange) continue;
    fun.asRanges = (fun.asRanges || 0) + 1;
    const ext = dir === -1 ? R.hi : R.lo;
    let j0 = -1; for (let q = R.end + 1; q <= last; q++) if (dir === -1 ? c[q].high > ext : c[q].low < ext) { j0 = q; break; }   // the FIRST raid of this side
    if (j0 < 0 || j0 < last - o.asWin || !isLondonWin(nyHour(c[j0].time))) continue;
    fun.asRaids = (fun.asRaids || 0) + 1;
    let r = -1; for (let q = j0; q <= Math.min(j0 + o.reclaim, last); q++) if (dir === -1 ? c[q].close < ext : c[q].close > ext) { r = q; break; }
    if (r < 0) continue;                                                     // it closed outside and stayed: a breakout, not a raid
    fun.asReclaimed = (fun.asReclaimed || 0) + 1;
    const level = dir === -1 ? c[j0].low : c[j0].high; let q2 = -1;
    for (let q = Math.max(r, j0 + 1); q <= Math.min(j0 + 6, last); q++) if (dir === -1 ? c[q].close < level : c[q].close > level) { q2 = q; break; }
    if (q2 < 0) continue;
    const body = Math.abs(c[q2].close - c[q2].open);
    if (body < A * o.asBody || (dir === -1 ? c[q2].close > c[q2].open : c[q2].close < c[q2].open)) continue; // the confirming candle must be a real candle in the trade direction
    fun.asConfirmed = (fun.asConfirmed || 0) + 1;
    let extPx = ext, extIdx = j0, strong = false;
    for (let q = j0; q <= q2; q++) {
      const v = dir === -1 ? c[q].high : c[q].low; if (dir === -1 ? v > extPx : v < extPx) { extPx = v; extIdx = q; }
      if (Math.abs(c[q].close - c[q].open) >= A * 0.9 && (dir === -1 ? c[q].close < c[q].open : c[q].close > c[q].open)) strong = true;
    }
    if (c[q2].high - c[q2].low >= A * 1.3) strong = true;
    const fvgs = openFvgs(c, findFvgs(c, j0, q2 + 1, dir, A), dir), ob = findOb(c, j0, dir);
    if (!fvgs.length && !ob) continue; if (!fvgs.length && !strong) continue;
    const pz = pickZone(ctx, dir, fvgs, ob, "fvg"); fun.asZones = (fun.asZones || 0) + 1;
    const lv = planLevels(ctx, dir, pz.zone, extPx); if (lv.rejected) { res.push({ rejected: lv.rejected }); continue; }
    if (last - q2 > o.validBars) { res.push({ rejected: "plan is too old" }); continue; }
    fun.planned++;
    const lc = planLifecycle(ctx, dir, pz.zone, lv.entry, lv.sl, lv.risk, q2); if (lc.rejected) { res.push({ rejected: lc.rejected }); continue; }
    fun.alive++;
    const other = { side: dir === -1 ? "sell" : "buy", price: dir === -1 ? R.lo : R.hi, kind: dir === -1 ? "asianL" : "asianH", i: dir === -1 ? R.loI : R.hiI };
    res.push({ model: "asian", dir, pool: { side: dir === -1 ? "buy" : "sell", price: ext, kind: dir === -1 ? "asianH" : "asianL", i: dir === -1 ? R.hiI : R.loI }, extraPools: [other], range: R, kill: nyHour(c[j0].time) < 5,
      sweepIdx: extIdx, reclaimIdx: r, extPx, ref: { price: level, i: j0 }, mssIdx: q2, disp: strong, zone: pz.zone, unicorn: false, confl: pz.confl, brk: null, fvg: !!pz.fvg, ob: !!ob,
      entry: lc.entry, sl: lv.sl, risk: lc.risk, state: lc.state, fillIdx: lc.fillIdx, entryMode: lc.entryMode, limitPrice: lc.limitPrice, entryNote: lc.entryNote });
  }
  return res;
}
function gradeOfAsian(ctx, s, tg, biasInfo) {
  const minScore = ctx.o.minScore ?? 5, pts = []; let score = 0;
  const add = (p, t) => { score += p; pts.push(`+${p} ${t}`); };
  add(2, `${s.dir === -1 ? "Asian range high" : "Asian range low"} raided in the London window and price closed back inside`);
  add(s.disp ? 2 : 1, s.disp ? "strong reversal displacement after the raid" : "reversal candle closed beyond the raid candle");
  if (s.confl) add(2, "FVG and order block overlap (confluence)"); else add(1, `${s.zone.type} left by the reversal`);
  if (biasInfo.d1 === s.dir) add(2, "Daily trend agrees"); if (biasInfo.h4 === s.dir) add(1, "H4 trend agrees");
  if (biasInfo.discount) add(1, s.dir === 1 ? "entry in the discount half of the H4 range" : "entry in the premium half of the H4 range");
  if (s.kill) add(1, "raid inside the London kill zone (02-05 New York)");
  if (/Asian range/.test(tg.tp2.kind)) add(1, "target is the other side of the Asian range"); else if (tg.tp2.rr >= 3) add(1, `target ${tg.tp2.rr.toFixed(1)}R away`);
  const grade = score >= 9 ? "A" : score >= 7 ? "B" : score >= minScore ? "C" : null; // max 12
  return { score, max: 12, grade, pts, session: getSessionFromServerTime(new Date(tms(ctx.c[s.mssIdx].time))) };
}

// ── Model 5: TREND ORDER BLOCK RETEST ───────────────────────────────────────────────────────────────────────
// With the Daily / H4 trend: price breaks the last swing with displacement (BOS). The last opposite candle at the base of that impulse
// is the order block. Wait with a limit order inside it. Stop just beyond the block, targets = next liquidity.
//   needs: Daily trend (or H4 when the Daily is flat) agreeing, a strong impulse, an order block that has not been retested yet.
function buildTrendOBs(ctx, dir) {
  const { c, atr, n, o, fun } = ctx, last = n - 1, A = atr[last], res = [];
  const piv = pivots(c, 2), refs = dir === 1 ? piv.hi : piv.lo;
  for (let q = last - 1; q >= Math.max(last - o.pbWin, 14); q--) {
    const ref = refs.filter((x) => x.i <= q - 3 && x.i >= q - 30).slice(-1)[0]; if (!ref) continue;
    if (dir === 1 ? c[q].close <= ref.price : c[q].close >= ref.price) continue;
    let first = true; for (let j = ref.i + 1; j < q; j++) if (dir === 1 ? c[j].close > ref.price : c[j].close < ref.price) { first = false; break; }
    if (!first) continue;                                                    // only the FIRST close beyond the swing is the break of structure
    fun.tbBreaks = (fun.tbBreaks || 0) + 1;
    let org = q; for (let j = q; j >= Math.max(0, q - 10); j--) if (dir === 1 ? c[j].low < c[org].low : c[j].high > c[org].high) org = j;
    const ob = findOb(c, org, dir); if (!ob) continue;                       // last opposite-colour candle at the base of the impulse
    let top = dir === 1 ? -Infinity : Infinity; for (let j = q; j <= Math.min(q + 2, last); j++) top = dir === 1 ? Math.max(top, c[j].high) : Math.min(top, c[j].low);
    const leg = dir === 1 ? top - ob.lo : ob.hi - top; if (leg < A * o.pbLeg) continue;
    let strong = false; for (let j = ob.i + 1; j <= q; j++) if (Math.abs(c[j].close - c[j].open) >= A * 0.9 && (dir === 1 ? c[j].close > c[j].open : c[j].close < c[j].open)) strong = true;
    if (!strong && leg < A * 2.5) continue;                                  // the block only counts when it launched a real impulse
    fun.tbBlocks = (fun.tbBlocks || 0) + 1;
    const fvgs = openFvgs(c, findFvgs(c, ob.i, q + 1, dir, A), dir), pz = pickZone(ctx, dir, fvgs, ob, "ob");
    const extPx = dir === 1 ? ob.lo : ob.hi, lv = planLevels(ctx, dir, pz.zone, extPx); if (lv.rejected) { res.push({ rejected: lv.rejected }); continue; }
    if (last - q > o.validBars) { res.push({ rejected: "plan is too old" }); continue; }
    fun.planned++;
    let hiIdx = q; for (let j = q; j <= last; j++) if (dir === 1 ? c[j].high > c[hiIdx].high : c[j].low < c[hiIdx].low) hiIdx = j; // the impulse extreme so far is the first target (a retest of the high / low)
    const impulseExt = { side: dir === 1 ? "buy" : "sell", price: dir === 1 ? c[hiIdx].high : c[hiIdx].low, kind: "swing", i: hiIdx };
    const missPx = dir === 1 ? top + A * o.tbMiss : top - A * o.tbMiss; // price running tbMiss ATR past the impulse extreme without coming back: the retest did not happen
    const lc = planLifecycle(ctx, dir, pz.zone, lv.entry, lv.sl, lv.risk, q, { missPx }); if (lc.rejected) { res.push({ rejected: lc.rejected }); continue; }
    fun.alive++;
    res.push({ model: "trendob", missPx, extraPools: [impulseExt], dir, pool: { i: -999, kind: "bos", price: ref.price, side: dir === 1 ? "buy" : "sell" }, kill: KILL.includes(getSessionFromServerTime(new Date(tms(c[q].time)))),
      sweepIdx: org, reclaimIdx: q, extPx, ref, mssIdx: q, disp: strong, zone: pz.zone, unicorn: false, confl: pz.confl, brk: null, fvg: pz.confl, ob: true,
      entry: lc.entry, sl: lv.sl, risk: lc.risk, state: lc.state, fillIdx: lc.fillIdx, entryMode: lc.entryMode, limitPrice: lc.limitPrice, entryNote: lc.entryNote });
  }
  return res;
}
function gradeOfTrendOB(ctx, s, tg, biasInfo) {
  const minScore = ctx.o.minScore ?? 5, pts = []; let score = 0;
  const add = (p, t) => { score += p; pts.push(`+${p} ${t}`); };
  add(s.disp ? 2 : 1, s.disp ? "break of structure with a strong displacement candle" : "break of structure with a large impulse leg");
  if (s.confl) add(2, "order block overlapping an open fair value gap"); else add(1, "untested order block at the base of the impulse");
  if (biasInfo.d1 === s.dir) add(2, "Daily trend agrees"); if (biasInfo.h4 === s.dir) add(1, "H4 trend agrees");
  if (biasInfo.discount) add(1, s.dir === 1 ? "entry in the discount half of the H4 range" : "entry in the premium half of the H4 range");
  if (s.kill) add(1, "break of structure inside a kill zone");
  if (tg.tp2.rr >= 3) add(1, `target ${tg.tp2.rr.toFixed(1)}R away`);
  const grade = score >= 8 ? "A" : score >= 6 ? "B" : score >= minScore ? "C" : null; // max 10
  return { score, max: 10, grade, pts, session: getSessionFromServerTime(new Date(tms(ctx.c[s.mssIdx].time))) };
}
// ── Models 6 and 7: CRT and MSNR (two ways of fading a reference level) ─────────────────────────────────────────
// Both take a reference level on a higher timeframe, wait for price to raid / touch it on the entry timeframe, and need a confirming candle
// that closes beyond the raid candle. The zone the turn leaves behind (FVG / order block) is entered with a limit order, stop beyond the raid
// extreme, targets = the other side of the range (CRT) or the next unused level (MSNR).
function fadeTail(ctx, dir, p) {
  const { c, atr, n, o, fun } = ctx, last = n - 1, A = atr[last], { j0, model } = p;
  const level = dir === -1 ? c[j0].low : c[j0].high; let q2 = -1;
  for (let q = Math.max(p.r0 ?? j0, j0 + 1); q <= Math.min(j0 + p.confWin, last); q++) {
    if (p.breakPx != null && (dir === -1 ? c[q].high > p.breakPx : c[q].low < p.breakPx)) break;   // the extreme was taken out again: the idea is dead
    if (dir === -1 ? c[q].close < level : c[q].close > level) { q2 = q; break; }
  }
  if (q2 < 0) return null;
  if (p.inside && !(c[q2].close > p.inside[0] && c[q2].close < p.inside[1])) return null;   // CRT: the confirming close must be back inside the range
  const body = Math.abs(c[q2].close - c[q2].open);
  if (body < A * o.asBody || (dir === -1 ? c[q2].close > c[q2].open : c[q2].close < c[q2].open)) return null; // a real candle in the trade direction
  fun[model + "Confirmed"] = (fun[model + "Confirmed"] || 0) + 1;
  let extPx = dir === -1 ? -Infinity : Infinity, extIdx = j0, strong = false;
  for (let q = j0; q <= q2; q++) {
    const v = dir === -1 ? c[q].high : c[q].low; if (dir === -1 ? v > extPx : v < extPx) { extPx = v; extIdx = q; }
    if (Math.abs(c[q].close - c[q].open) >= A * 0.9 && (dir === -1 ? c[q].close < c[q].open : c[q].close > c[q].open)) strong = true;
  }
  if (c[q2].high - c[q2].low >= A * 1.3) strong = true;
  const fvgs = openFvgs(c, findFvgs(c, j0, q2 + 1, dir, A), dir), ob = findOb(c, j0, dir);
  if (!fvgs.length && !ob) return null; if (!fvgs.length && !strong) return null;
  const pz = pickZone(ctx, dir, fvgs, ob, "fvg"); fun[model + "Zones"] = (fun[model + "Zones"] || 0) + 1;
  const lv = planLevels(ctx, dir, pz.zone, extPx); if (lv.rejected) return { rejected: lv.rejected };
  if (last - q2 > o.validBars) return { rejected: "plan is too old" };
  fun.planned++;
  const lc = planLifecycle(ctx, dir, pz.zone, lv.entry, lv.sl, lv.risk, q2); if (lc.rejected) return { rejected: lc.rejected };
  fun.alive++;
  return { model, dir, pool: p.pool, extraPools: p.extraPools, levelRef: p.levelRef, headPts: p.headPts, headText: p.headText, kill: KILL.includes(getSessionFromServerTime(new Date(tms(c[q2].time)))),
    sweepIdx: extIdx, reclaimIdx: p.r0 ?? j0, extPx, ref: { price: level, i: j0 }, mssIdx: q2, disp: strong, zone: pz.zone, unicorn: false, confl: pz.confl, brk: null, fvg: !!pz.fvg, ob: !!ob,
    entry: lc.entry, sl: lv.sl, risk: lc.risk, state: lc.state, fillIdx: lc.fillIdx, entryMode: lc.entryMode, limitPrice: lc.limitPrice, entryNote: lc.entryNote };
}
function gradeOfFade(ctx, s, tg, biasInfo) {
  const minScore = ctx.o.minScore ?? 5, pts = []; let score = 0;
  const add = (p, t) => { score += p; pts.push(`+${p} ${t}`); };
  add(s.headPts, s.headText);
  add(s.disp ? 2 : 1, s.disp ? "strong reversal displacement after the raid" : "reversal candle closed beyond the raid candle");
  if (s.confl) add(2, "FVG and order block overlap (confluence)"); else add(1, `${s.zone.type} left by the reversal`);
  if (biasInfo.d1 === s.dir) add(2, "Daily trend agrees"); if (biasInfo.h4 === s.dir) add(1, "H4 trend agrees");
  if (biasInfo.discount) add(1, s.dir === 1 ? "entry in the discount half of the H4 range" : "entry in the premium half of the H4 range");
  if (s.kill) add(1, "reversal inside a kill zone");
  if (/CRT|MSNR/.test(tg.tp2.kind)) add(1, `target is the ${tg.tp2.kind}`); else if (tg.tp2.rr >= 3) add(1, `target ${tg.tp2.rr.toFixed(1)}R away`);
  const grade = score >= 9 ? "A" : score >= 7 ? "B" : score >= minScore ? "C" : null;
  return { score, max: 10 + s.headPts, grade, pts, session: getSessionFromServerTime(new Date(tms(ctx.c[s.mssIdx].time))) };
}

// ── Model 6: CRT (candle range theory) on H4 ─────────────────────────────────────────────────────────────────
//   C1 is the last CLOSED H4 candle before the current H4 window. C2, the H4 candle that is forming now (or just finished), takes out ONE side of C1
//   (wick beyond it) and price closes back inside C1's range. The other side of C1 (and its midpoint) is the target. C2 does not have to be finished:
//   like most CRT traders, the entry is taken on the turn, so the M15 zone left by the reversal is entered once a candle closes beyond the raid candle.
function buildCrt(ctx, dir) {
  const { c, atr, n, o, fun, h4 } = ctx, last = n - 1, res = [];
  if (!h4 || h4.length < 20) return res;
  const a4 = atrSeries(h4), H4MS = TF_SEC.H4 * 1000, anchor = tms(h4[0].time), tl = tms(c[last].time);
  const w1 = anchor + Math.floor((tl - anchor) / H4MS) * H4MS;                                  // start of the H4 window holding the newest M15 candle
  for (const ws of [w1, w1 - H4MS]) {                                                           // C2 = the current window, or the one that just finished
    const k1 = h4.findIndex((x) => tms(x.time) === ws - H4MS); if (k1 < 1) continue;            // C1 must be a closed H4 candle
    const c1 = h4[k1], A4 = a4[k1]; if (!A4) continue;
    const rng = c1.high - c1.low; if (rng < A4 * o.crtMin || rng > A4 * o.crtMax) continue;
    let s0 = -1, e0 = -1; for (let q = last; q >= 0; q--) { const t = tms(c[q].time); if (t >= ws + H4MS) continue; if (e0 < 0) e0 = q; if (t < ws) break; s0 = q; }
    if (s0 < 0 || e0 - s0 < 3) continue;
    let j0 = s0, lo2 = Infinity, hi2 = -Infinity; for (let q = s0; q <= e0; q++) { if (dir === -1 ? c[q].high > c[j0].high : c[q].low < c[j0].low) j0 = q; lo2 = Math.min(lo2, c[q].low); hi2 = Math.max(hi2, c[q].high); }
    const ext = dir === -1 ? c[j0].high : c[j0].low, poke = dir === -1 ? ext - c1.high : c1.low - ext; if (poke < A4 * o.crtSweep) continue;
    if (dir === -1 ? lo2 < c1.low : hi2 > c1.high) continue;                                    // took both sides: an outside bar, no edge
    fun.crtRaids = (fun.crtRaids || 0) + 1;
    const mid = (c1.high + c1.low) / 2, tside = dir === -1 ? "sell" : "buy";
    const extraPools = [{ side: tside, price: dir === -1 ? c1.low : c1.high, kind: dir === -1 ? "crtL" : "crtH", i: -1 }, { side: tside, price: mid, kind: "crtM", i: -1 }];
    const r = fadeTail(ctx, dir, { model: "crt", j0, confWin: o.crtConf, breakPx: ext, inside: [c1.low, c1.high], pool: { side: dir === -1 ? "buy" : "sell", price: dir === -1 ? c1.high : c1.low, kind: dir === -1 ? "crtH" : "crtL", i: -997 }, extraPools,
      headPts: 2, headText: `H4 CRT: the current H4 candle took the previous candle's ${dir === -1 ? "high" : "low"} and price closed back inside its range`, levelRef: { kind: "crt", label: "previous H4 candle range (C1)", high: c1.high, low: c1.low } });
    if (r) res.push(r);
  }
  return res;
}

// ── Model 7: MSNR (Malaysian support and resistance) ─────────────────────────────────────────────────────────
//   Levels come from the CLOSING-price line chart: an A-level is a closing peak, a V-level a closing valley (H4 and Daily), big enough to matter.
//   FRESH   the level has not been touched since it formed                      -> fade its first touch (A = resistance, V = support)
//   FLIPPED a candle closed through it and price has not been back since          -> trade its first retest from the other side
//   Entry: M15 zone after the first touch turns, confirmed by a candle closing beyond the touch candle. Target: the next unused level.
function msnrLevels(ctx) {
  if (ctx._ms) return ctx._ms;
  const { h4, d1, atr, n, o } = ctx, A = atr[n - 1], tol = A * o.msTol, out = [];
  const scan = (arr, tf, head, maxAge) => {
    if (!arr || arr.length < 14) return;
    const a = atrSeries(arr), K = 2, sec = TF_SEC[tf] * 1000, endT = tms(arr[arr.length - 1].time) + sec;
    for (let p = Math.max(K, arr.length - maxAge); p < arr.length - K; p++) {
      const L = arr[p].close; let isA = true, isV = true, ext = L;
      for (let j = p - K; j <= p + K; j++) { if (j === p) continue; if (arr[j].close >= L) isA = false; if (arr[j].close <= L) isV = false; ext = isA ? Math.min(ext, arr[j].close) : Math.max(ext, arr[j].close); }
      if (!isA && !isV) continue;
      const At = a[p] || a[p - 1]; if (!At || Math.abs(L - ext) < At * o.msAmp) continue;      // a real swing, not a wiggle
      let state = "fresh", broken = false;
      for (let j = p + K + 1; j < arr.length; j++) {
        const x = arr[j];
        if (!broken) { if (isA ? x.close > L : x.close < L) { broken = true; state = "flipped"; continue; } if (isA ? x.high >= L - tol : x.low <= L + tol) { state = "used"; break; } }
        else if (isA ? x.low <= L + tol : x.high >= L - tol) { state = "used"; break; }
      }
      if (state === "used") continue;
      out.push({ price: L, type: isA ? "A" : "V", state, tf, head, endT, dir: state === "fresh" ? (isA ? -1 : 1) : (isA ? 1 : -1) });
    }
  };
  scan(h4, "H4", 2, o.msAgeH4); scan(d1, "D1", 3, o.msAgeD1);
  ctx._ms = out; return out;
}
function buildMsnr(ctx, dir) {
  const { c, atr, n, o, fun } = ctx, last = n - 1, A = atr[last], tol = A * o.msTol, res = [], all = msnrLevels(ctx);
  for (const L of all) {
    if (L.dir !== dir) continue;
    let jS = -1; for (let q = 0; q <= last; q++) if (tms(c[q].time) >= L.endT) { jS = q; break; }   // candles after the last closed higher-timeframe candle
    if (jS < 0) continue;
    let j0 = -1; for (let q = jS; q <= last; q++) if (dir === -1 ? c[q].high >= L.price - tol : c[q].low <= L.price + tol) { j0 = q; break; }   // the FIRST touch
    if (j0 < 0 || j0 < last - o.msWin) continue;
    fun.msTouched = (fun.msTouched || 0) + 1;
    let r = -1; for (let q = j0; q <= Math.min(j0 + o.reclaim, last); q++) if (dir === -1 ? c[q].close < L.price : c[q].close > L.price) { r = q; break; }
    if (r < 0) continue;                                                                        // closed through it: that is a break, not a rejection
    fun.msReclaimed = (fun.msReclaimed || 0) + 1;
    const tside = dir === -1 ? "sell" : "buy";
    const extraPools = all.filter((x) => (dir === -1 ? x.price < L.price : x.price > L.price)).map((x) => ({ side: tside, price: x.price, kind: x.type === "A" ? "msnrA" : "msnrV", i: -1 }));
    const nm = `${L.type}-level (${L.tf} close ${L.type === "A" ? "peak" : "valley"})`;
    const out = fadeTail(ctx, dir, { model: "msnr", j0, r0: r, confWin: 6, pool: { side: dir === -1 ? "buy" : "sell", price: L.price, kind: L.type === "A" ? "msnrA" : "msnrV", i: -996 }, extraPools,
      headPts: L.head, headText: L.state === "fresh" ? `MSNR: first touch of an unused ${nm} at ${tidy(L.price)}` : `MSNR: first retest of a flipped ${nm} at ${tidy(L.price)}, now ${dir === 1 ? "support" : "resistance"}`,
      levelRef: { kind: "msnr", label: `${L.state} ${nm}`, price: L.price, state: L.state, tf: L.tf } });
    if (out) res.push(out);
  }
  return res;
}

// ── Models 8-11: four plain rule-based strategies (no ICT patterns), entered at market when the rule triggers ──────────────────
// EMA pullback (ematp) · Donchian breakout (donchian) · Opening-range breakout (orb) · Bollinger mean reversion (meanrev)
function emaSeries(v, len) { const out = new Array(v.length).fill(null); if (v.length < len) return out; const k = 2 / (len + 1); let e = v.slice(0, len).reduce((a, b) => a + b, 0) / len; out[len - 1] = e; for (let i = len; i < v.length; i++) { e = v[i] * k + e * (1 - k); out[i] = e; } return out; }
const idxAtOrAfter = (c, t) => { let q = c.length; while (q > 0 && tms(c[q - 1].time) >= t) q--; return q < c.length ? q : -1; };
const nyMin = (t) => { const d = new Date(tms(t)); return (d.getUTCHours() * 60 + d.getUTCMinutes() - 420 + 1440) % 1440; }; // minutes since midnight, New York (server = NY + 7h)
// shared tail: market entry at the current price if the trigger is fresh, stop from the rule, gates, plan fields
function ruleTail(ctx, dir, p) {
  const { c, atr, n, o, fun } = ctx, last = n - 1, A = atr[last], px = c[last].close;
  if (last - p.trig > o.ruleFresh) return null;
  let sl = p.sl;
  if (dir === 1 ? sl >= px : sl <= px) return { rejected: "price is already beyond the stop" };
  for (let q = p.trig + 1; q <= last; q++) if (dir === 1 ? c[q].low <= sl : c[q].high >= sl) return { rejected: "stop level hit since the trigger" };
  let risk = Math.abs(px - sl);
  if (risk < A * o.minRisk) { risk = A * o.minRisk; sl = px - dir * risk; }
  if (risk > A * o.maxRisk) return { rejected: `stop too wide (${(risk / A).toFixed(1)} ATR)` };
  const fm = ((px - p.trigPx) * dir) / risk; if (fm > o.chaseR) return { rejected: `price already ran ${fm.toFixed(1)}R from the trigger: do not chase` };
  fun.planned++; fun.alive++; fun[p.model + "Signals"] = (fun[p.model + "Signals"] || 0) + 1;
  return { model: p.model, dir, pool: p.pool, extraPools: p.extraPools, onlyExtra: !!p.onlyExtra, levelRef: p.levelRef, headPts: p.headPts, headText: p.headText, strength: p.strength || 0, strengthText: p.strengthText, flat: !!p.flat,
    kill: KILL.includes(getSessionFromServerTime(new Date(tms(c[p.trig].time)))), sweepIdx: p.trig, reclaimIdx: p.trig, extPx: sl, ref: { price: p.refPx, i: p.trig }, mssIdx: p.trig, disp: false,
    zone: { lo: px - A * 0.1, hi: px + A * 0.1, type: "Market entry" }, unicorn: false, confl: false, brk: null, fvg: false, ob: false, entry: px, sl, risk, state: "active", fillIdx: last, entryMode: "market", limitPrice: null,
    entryNote: `Rule triggered ${last - p.trig} candle(s) ago. Enter at market (about ${tidy(px)}); stop ${tidy(sl)}.` };
}
function gradeOfRule(ctx, s, tg, biasInfo) {
  const minScore = ctx.o.ruleMin ?? 3, pts = []; let score = 0;
  const add = (p, t) => { score += p; pts.push(`+${p} ${t}`); };
  add(s.headPts, s.headText); if (s.strength) add(s.strength, s.strengthText);
  if (s.flat) add(2, "Daily trend is flat (range conditions)"); else if (biasInfo.d1 === s.dir) add(2, "Daily trend agrees");
  if (biasInfo.h4 === s.dir) add(1, "H4 trend agrees");
  if (s.kill) add(1, "trigger inside a kill zone");
  if (tg.tp2.rr >= 3) add(1, `target ${tg.tp2.rr.toFixed(1)}R away`);
  const grade = score >= 7 ? "A" : score >= 6 ? "B" : score >= minScore ? "C" : null; // max 8
  return { score, max: 8, grade, pts, session: getSessionFromServerTime(new Date(tms(ctx.c[s.mssIdx].time))) };
}
const rulePool = (dir, price) => ({ side: dir === -1 ? "buy" : "sell", price, kind: "rule", i: -995 });

// 1. EMA pullback: Daily trend + H4 EMA20/EMA50 in trend order. Price pulls back to the H4 EMA20, then an M15 candle closes beyond the touch candle.
function buildEmaPb(ctx, dir) {
  const { c, atr, n, o, fun, h4, bD } = ctx, last = n - 1, A = atr[last], res = [];
  if (!h4 || h4.length < 60 || bD.dir !== dir) return res;
  const cl = h4.map((x) => x.close), e20 = emaSeries(cl, 20), e50 = emaSeries(cl, 50), k = h4.length - 1, E = e20[k];
  if (E == null || e50[k] == null || (dir === 1 ? !(E > e50[k] && cl[k] > e50[k]) : !(E < e50[k] && cl[k] < e50[k]))) return res;
  fun.epTrend = (fun.epTrend || 0) + 1;
  for (let q2 = last; q2 >= Math.max(8, last - o.ruleFresh); q2--) {
    const x = c[q2], body = Math.abs(x.close - x.open);
    if (body < A * o.asBody || (dir === 1 ? x.close <= x.open : x.close >= x.open)) continue;
    for (let j = q2 - 1; j >= Math.max(1, q2 - o.epWin); j--) {
      const touched = dir === 1 ? c[j].low <= E + 0.3 * A && c[j].low >= E - 2 * A : c[j].high >= E - 0.3 * A && c[j].high <= E + 2 * A;
      if (!touched || (dir === 1 ? x.close <= c[j].high : x.close >= c[j].low)) continue;
      fun.epTouch = (fun.epTouch || 0) + 1;
      const ext = dir === 1 ? Math.min(...c.slice(j, q2 + 1).map((v) => v.low)) : Math.max(...c.slice(j, q2 + 1).map((v) => v.high));
      const r = ruleTail(ctx, dir, { model: "ematp", trig: q2, trigPx: x.close, refPx: E, sl: dir === 1 ? ext - 0.5 * A : ext + 0.5 * A, pool: rulePool(dir, E), headPts: 2, headText: `Pullback to the H4 EMA20 (${tidy(E)}) in a ${dir === 1 ? "up" : "down"}trend, then a candle closing beyond the touch candle`,
        strength: body >= A * 0.9 ? 1 : 0, strengthText: "strong trigger candle", levelRef: { kind: "ematp", label: "H4 EMA20 / EMA50 trend", price: E } });
      if (r) res.push(r); break;
    }
    if (res.length) break;
  }
  return res;
}
// 2. Donchian breakout: the last closed H4 candle closes beyond the prior 20-candle high / low, with the Daily trend. Stop 2 H4 ATR.
function buildDonchian(ctx, dir) {
  const { c, n, o, fun, h4, bD } = ctx, last = n - 1, res = [];
  if (!h4 || h4.length < 30 || bD.dir !== dir) return res;
  const a4 = atrSeries(h4), k = h4.length - 1, L = o.dcLen, A4 = a4[k]; if (!A4) return res;
  const chan = (end) => (dir === 1 ? Math.max(...h4.slice(end - L, end).map((x) => x.high)) : Math.min(...h4.slice(end - L, end).map((x) => x.low)));
  const beyond = (i, lvl) => (dir === 1 ? h4[i].close > lvl : h4[i].close < lvl);
  const lvl = chan(k); if (!beyond(k, lvl) || beyond(k - 1, chan(k - 1))) return res;           // a NEW breakout only
  fun.dcBreaks = (fun.dcBreaks || 0) + 1;
  const trig = idxAtOrAfter(c, tms(h4[k].time) + TF_SEC.H4 * 1000); if (trig < 0) return res;
  const body = Math.abs(h4[k].close - h4[k].open), entryRef = h4[k].close;
  const r = ruleTail(ctx, dir, { model: "donchian", trig, trigPx: c[trig].close, refPx: lvl, sl: entryRef - dir * o.stopAtr * A4, pool: rulePool(dir, lvl), headPts: 2, headText: `H4 closed beyond the prior ${L}-candle ${dir === 1 ? "high" : "low"} (${tidy(lvl)}) with the Daily trend`,
    strength: body >= A4 * 0.6 ? 1 : 0, strengthText: "strong breakout candle", levelRef: { kind: "donchian", label: `${L}-candle H4 channel`, price: lvl } });
  if (r) res.push(r);
  return res;
}
// 3. Opening-range breakout: the first hour after the London open (02:00 NY) and the New York open (09:30 NY). First M15 close beyond the range, with the Daily trend.
function buildOrb(ctx, dir) {
  const { c, atr, n, o, fun, bD } = ctx, last = n - 1, A = atr[last], res = [];
  if (bD.dir !== dir) return res;
  for (const [name, start] of [["London", 120], ["New York", 570]]) {
    let s = -1; for (let q = last - 4; q >= Math.max(1, last - 200); q--) if (nyMin(c[q].time) === start) { s = q; break; }   // the most recent session open
    if (s < 0 || nyMin(c[s + 3].time) !== start + 45) continue;
    let hi = -Infinity, lo = Infinity; for (let q = s; q <= s + 3; q++) { hi = Math.max(hi, c[q].high); lo = Math.min(lo, c[q].low); }
    const h = hi - lo; if (h < A * o.orMin || h > A * o.orMax) continue;
    fun.orRanges = (fun.orRanges || 0) + 1;
    let q = -1; for (let j = s + 4; j <= Math.min(s + 4 + o.orWin, last); j++) if (c[j].close > hi || c[j].close < lo) { q = j; break; }
    if (q < 0 || (dir === 1 ? c[q].close < hi : c[q].close > lo)) continue;                   // the first break must be in the trade direction
    fun.orBreaks = (fun.orBreaks || 0) + 1;
    const body = Math.abs(c[q].close - c[q].open), lvl = dir === 1 ? hi : lo;
    const r = ruleTail(ctx, dir, { model: "orb", trig: q, trigPx: c[q].close, refPx: lvl, sl: dir === 1 ? lo - 0.1 * A : hi + 0.1 * A, pool: rulePool(dir, lvl), headPts: 2, headText: `${name} opening range (first hour) broken ${dir === 1 ? "upward" : "downward"} with the Daily trend`,
      strength: body >= A * 0.9 ? 1 : 0, strengthText: "strong breakout candle", levelRef: { kind: "orb", label: `${name} opening range`, high: hi, low: lo } });
    if (r) res.push(r);
  }
  return res;
}
// 4. Bollinger mean reversion: Daily trend flat; the last closed H4 candle closed outside its 20-candle Bollinger band; an M15 reversal candle follows. Target the band's middle.
function buildMeanRev(ctx, dir) {
  const { c, atr, n, o, fun, h4, bD } = ctx, last = n - 1, A = atr[last], res = [];
  if (!h4 || h4.length < 30 || bD.dir !== 0) return res;
  const a4 = atrSeries(h4), k = h4.length - 1, A4 = a4[k]; if (!A4) return res;
  const w = h4.slice(k - o.bbLen + 1, k + 1).map((x) => x.close), m = w.reduce((a, b) => a + b, 0) / w.length, sd = Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / (w.length - 1));
  const band = m + (dir === -1 ? 1 : -1) * o.bbK * sd; if (dir === -1 ? h4[k].close <= band : h4[k].close >= band) return res;
  fun.mrOut = (fun.mrOut || 0) + 1;
  const e = idxAtOrAfter(c, tms(h4[k].time) + TF_SEC.H4 * 1000); if (e < 0) return res;
  for (let q = last; q >= Math.max(e + 1, last - o.ruleFresh); q--) {
    const x = c[q], body = Math.abs(x.close - x.open);
    if (body < A * o.asBody || (dir === -1 ? !(x.close < x.open && x.close < c[q - 1].low) : !(x.close > x.open && x.close > c[q - 1].high))) continue;
    const ext = dir === -1 ? Math.max(h4[k].high, ...c.slice(e, last + 1).map((v) => v.high)) : Math.min(h4[k].low, ...c.slice(e, last + 1).map((v) => v.low));
    const r = ruleTail(ctx, dir, { model: "meanrev", trig: q, trigPx: x.close, refPx: band, sl: dir === -1 ? ext + 0.2 * A4 : ext - 0.2 * A4, flat: true, pool: rulePool(dir, band),
      extraPools: [{ side: dir === -1 ? "sell" : "buy", price: m, kind: "bbMid", i: -1 }], onlyExtra: true, headPts: 2, headText: `H4 closed ${dir === -1 ? "above" : "below"} its Bollinger band (${o.bbLen}, ${o.bbK}) and an M15 reversal candle followed`,
      strength: body >= A * 0.9 ? 1 : 0, strengthText: "strong reversal candle", levelRef: { kind: "meanrev", label: "H4 Bollinger band", price: band, middle: m } });
    if (r) res.push(r); break;
  }
  return res;
}

const SINGLE_MODELS = { sb: [buildSilverBullets, gradeOfSB], asian: [buildAsian, gradeOfAsian], trendob: [buildTrendOBs, gradeOfTrendOB], crt: [buildCrt, gradeOfFade], msnr: [buildMsnr, gradeOfFade], ematp: [buildEmaPb, gradeOfRule], donchian: [buildDonchian, gradeOfRule], orb: [buildOrb, gradeOfRule], meanrev: [buildMeanRev, gradeOfRule] };

const RULE_MODELS = ["ematp", "donchian", "orb", "meanrev"], RULE_NAME = { ematp: "EMA pullback", donchian: "Donchian breakout", orb: "Opening-range breakout", meanrev: "Mean reversion" }, RULE_MODEL_NAME = { ematp: "ema_pullback", donchian: "donchian_breakout", orb: "opening_range", meanrev: "mean_reversion" };
const POOL_LABEL = { bbMid: "H4 Bollinger middle band", asianH: "Asian range high", asianL: "Asian range low", crtH: "CRT range high", crtL: "CRT range low", crtM: "CRT range midpoint", msnrA: "MSNR A-level", msnrV: "MSNR V-level" };
// next liquidity beyond the entry in the trade direction → TP2 / TP3
function targets(ctx, s) {
  const { c, atr, n, o, h4, d1 } = ctx, A = atr[n - 1], dir = s.dir, side = dir === -1 ? "sell" : "buy", out = [];
  const consider = (price, kind) => { const rr = (dir === -1 ? s.entry - price : price - s.entry) / s.risk; if (rr > 0.3) out.push({ price, kind, rr }); };
  for (const p of ctx.pools) if (p.side === side && p.i !== s.pool.i) { if (p.i >= 0 && !unbrokenSince(c, p.i + 1, n - 1, p.price, side)) continue; consider(p.price, POOL_LABEL[p.kind] || (p.kind === "pdh" || p.kind === "pdl" ? p.kind.toUpperCase() : p.kind === "equal" ? "equal " + (dir === -1 ? "lows" : "highs") : "swing " + (dir === -1 ? "low" : "high"))); }
  if (h4 && h4.length > 20) { const p4 = pivots(h4.slice(-80), 2); for (const x of (dir === -1 ? p4.lo : p4.hi)) { const sub = h4.slice(-80), later = sub.slice(x.i + 1); if (later.every((b) => (dir === -1 ? b.close > x.price : b.close < x.price))) consider(x.price, "H4 swing " + (dir === -1 ? "low" : "high")); } }
  if (d1 && d1.length > 5) { const w = d1.slice(-10); consider(dir === -1 ? Math.min(...w.map((b) => b.low)) : Math.max(...w.map((b) => b.high)), "10-day " + (dir === -1 ? "low" : "high")); }
  out.sort((a, b) => a.rr - b.rr);
  const dedup = []; for (const t of out) if (!dedup.some((u) => Math.abs(u.price - t.price) < A * 0.2)) dedup.push(t);
  const tp1 = { price: s.entry + (dir === -1 ? -s.risk : s.risk) * o.tp1R, rr: o.tp1R, kind: "fixed 1R" };
  const nearBlock = dedup.find((t) => t.rr >= 0.8 && t.rr < o.minRR);
  const far = dedup.filter((t) => t.rr >= o.minRR && t.rr <= o.maxRR);
  let tp2, tp3 = null, note = "";
  if (far.length) { tp2 = far[0]; tp3 = far.find((t) => t.rr >= Math.max(tp2.rr + 0.75, 3)) || null; note = nearBlock ? `a closer pool at ${nearBlock.rr.toFixed(1)}R is an obstacle but the plan runs beyond it` : ""; }
  else if (!dedup.some((t) => t.rr >= 0.8 && t.rr < o.minRR)) { const rr = o.openAirR; tp2 = { price: s.entry + (dir === -1 ? -s.risk : s.risk) * rr, rr, kind: `fixed ${rr}R (no liquidity within ${o.maxRR}R)` }; }
  else return { rejected: `the nearest liquidity target is only ${dedup.find((t) => t.rr >= 0.8).rr.toFixed(1)}R away (min ${o.minRR}R)` };
  return { tp1, tp2, tp3, note };
}

function gradeOf(ctx, s, tg, biasInfo) {
  const minScore = ctx.o.minScore ?? 5;
  const { c } = ctx, pts = [], why = []; let score = 0;
  const add = (p, t) => { score += p; pts.push(`+${p} ${t}`); };
  add(1, `${s.dir === -1 ? "Buy-side" : "Sell-side"} liquidity sweep (${s.pool.kind === "equal" ? "equal " + (s.dir === -1 ? "highs" : "lows") : s.pool.kind === "pdh" ? "previous-day high" : s.pool.kind === "pdl" ? "previous-day low" : "swing " + (s.dir === -1 ? "high" : "low")})`);
  if (s.pool.kind !== "swing") add(1, "sweep of a high-significance pool");
  add(s.disp ? 2 : 1, s.disp ? "market-structure shift with strong displacement" : "market-structure shift (weak displacement)");
  if (s.brk) add(3, "breaker block overlapping a fair value gap (true unicorn)"); else if (s.unicorn || s.confl) add(2, "FVG and order block overlap (confluence)"); else add(1, `${s.zone.type} left by the displacement`);
  if (biasInfo.d1 === s.dir) add(2, "Daily trend agrees"); if (biasInfo.h4 === s.dir) add(1, "H4 trend agrees");
  if (biasInfo.discount) add(1, s.dir === 1 ? "entry in the discount half of the H4 range" : "entry in the premium half of the H4 range");
  const sess = getSessionFromServerTime(new Date(tms(c[s.mssIdx].time)));
  if (KILL.includes(sess)) add(1, `structure shift inside the ${sess.replace("_", " ").toUpperCase()} kill zone`);
  if (tg.tp2.rr >= 3) add(1, `target ${tg.tp2.rr.toFixed(1)}R away`);
  const grade = score >= 9 ? "A" : score >= 7 ? "B" : score >= minScore ? "C" : null;
  return { score, grade, pts, session: sess };
}

// MT5 candle times are BROKER SERVER time (New York + 7h) written as if they were UTC. Convert to a real instant.
function serverOffsetMs(ms) {
  const d = new Date(ms), p = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour12: false, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(d);
  const g = (t) => Number(p.find((x) => x.type === t).value);
  const nyAsUtc = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute"));
  return (7 * 3600 + (nyAsUtc - ms) / 1000) * 1000; // server minus UTC: +2h in winter, +3h in summer
}
// Market closed (weekend/holiday) or the bridge stopped: the newest closed candle is much older than it should be.
function staleReason(c, tfSec, now) {
  if (process.env.SIGNAL_STALE_CHECK === "0" || now === "skip") return null;
  const last = c[c.length - 1], open = tms(last.time), realClose = open + tfSec * 1000 - serverOffsetMs(open);
  const ageMin = (now - realClose) / 60000, limit = (tfSec / 60) * 3 + 60;
  return ageMin > limit ? `Market looks closed or data is not live (newest candle is ${ageMin >= 120 ? Math.round(ageMin / 60) + " h" : Math.round(ageMin) + " min"} old)` : null;
}

const fr_of = (o) => Math.min(Math.max(Number.isFinite(Number(o.entryFrac)) ? Number(o.entryFrac) : 0.5, 0), 1);
function analyze(pair, tf, opts = {}) {
  const o = { entryFrac: 0.5, sweepWin: 30, reclaim: 3, mssMax: 12, validBars: 32, maxAway: 5, slBuf: 0.25, minRisk: 0.6, maxRisk: 3.5, tp1R: 1, minRR: 2, maxRR: 7, openAirR: 3, counterTrend: "block", minScore: 5, pullback: false, pbWin: 40, pbLeg: 1.8, chaseR: 0.5, classic: false, sb: false, sbBody: 0.5, sbValidMin: 45, asian: false, trendob: false, asWin: 24, asMinRange: 1.5, asMaxRange: 20, asBody: 0.4, tbMiss: 3, crt: false, msnr: false, crtWin: 3, crtMin: 0.6, crtMax: 3, crtSweep: 0.05, crtConf: 8, msAmp: 1, msTol: 0.1, msWin: 24, msAgeH4: 120, msAgeD1: 40, ematp: false, donchian: false, orb: false, meanrev: false, ruleFresh: 3, ruleMin: 3, epWin: 6, dcLen: 20, stopAtr: 2, orMin: 1.2, orMax: 10, orWin: 16, bbLen: 20, bbK: 2, ...opts };
  const isRule = o.ematp || o.donchian || o.orb || o.meanrev; // rule-based engines: wider stops (H4 scale), nearer targets accepted
  if (isRule && opts.maxRisk == null) o.maxRisk = 24;
  if ((o.sb || o.asian || o.crt || o.msnr || isRule) && opts.minRR == null) o.minRR = 1.5; // the Silver Bullet, Asian-range, CRT and MSNR models aim for the nearest liquidity / level, so they accept a nearer target
  const only = o.sb ? "sb" : o.asian ? "asian" : o.trendob ? "trendob" : o.crt ? "crt" : o.msnr ? "msnr" : o.ematp ? "ematp" : o.donchian ? "donchian" : o.orb ? "orb" : o.meanrev ? "meanrev" : null; // single-model engines run only their own model
  const entryKey = o.sb && tf.M5 && tf.M5.length >= 120 ? "M5" : tf.M15 ? "M15" : tf.H1 ? "H1" : "M5", raw = tf[entryKey]; // the Silver Bullet works best on M5
  if (!raw || raw.length < 80) return { pair, skipped: true, reason: "Not enough candle history (need 80+ on the entry timeframe)" };
  const c = raw.slice(0, -1), d1 = tf.D1?.length > 12 ? tf.D1.slice(0, -1) : null, h4 = tf.H4?.length > 30 ? tf.H4.slice(0, -1) : null; // drop the forming candle
  if (!d1 && !h4) return { pair, skipped: true, reason: "Need D1 or H4 candles for the trend bias" };
  { const why = staleReason(c, TF_SEC[entryKey], opts.skipStale ? "skip" : (opts.now ?? Date.now())); if (why) return { pair, skipped: true, stale: true, reason: why }; }
  const atr = atrSeries(c), n = c.length; if (atr[n - 1] == null) return { pair, skipped: true, reason: "Not enough candles for ATR" };
  const bD = d1 ? biasOf(d1, 2) : { dir: 0, structure: "n/a", note: "no D1 data" }, b4 = h4 ? biasOf(h4, 3) : { dir: 0, structure: "n/a", note: "no H4 data" };
  const fun = { pools: 0, sweeps: 0, reclaimed: 0, mss: 0, zones: 0, planned: 0, alive: 0, graded: 0, blockedByDaily: 0, pbBreaks: 0, pbZones: 0, pbAlive: 0 };
  const pools = buildPools(c, atr[n - 1], d1), ctx = { c, atr, n, o, pools, h4, d1, fun, bD, b4 }; fun.pools = pools.length;
  const rangeSrc = h4 ? h4.slice(-60) : d1.slice(-20), rHi = Math.max(...rangeSrc.map((x) => x.high)), rLo = Math.min(...rangeSrc.map((x) => x.low)), rMid = (rHi + rLo) / 2;
  const rejects = []; let best = null;
  for (const dir of [-1, 1]) {
    const counter = bD.dir === -dir;      // trading against the Daily trend
    if (counter && (o.counterTrend === "block" || (o.counterTrend === "h4" && b4.dir !== dir))) { fun.blockedByDaily++; rejects.push(`${dir === 1 ? "long" : "short"} setups ignored: Daily trend is ${bD.dir === 1 ? "up" : "down"}${o.counterTrend === "h4" ? " and H4 does not agree" : ""}`); continue; }
    if (only) { // Silver Bullet / Asian-range / Trend-OB engines: only their own model
      if (only === "trendob" && !((bD.dir === dir || (bD.dir === 0 && b4.dir === dir)) && b4.dir !== -dir)) { rejects.push(`${dir === 1 ? "long" : "short"} order-block setups ignored: no Daily/H4 trend in that direction`); continue; }
      const [build, grader] = SINGLE_MODELS[only];
      for (const s of build(ctx, dir)) {
        if (s.rejected) { rejects.push(s.rejected); continue; }
        const tg = targets(s.onlyExtra ? { ...ctx, pools: s.extraPools, h4: null, d1: null } : s.extraPools ? { ...ctx, pools: s.extraPools.concat(ctx.pools) } : ctx, s); if (tg.rejected) { rejects.push(tg.rejected); continue; }
        const bias = { d1: bD.dir, h4: b4.dir, discount: dir === 1 ? s.entry < rMid : s.entry > rMid };
        const g = grader(ctx, s, tg, bias); if (!g.grade) { rejects.push(`score ${g.score} below ${o.minScore}`); continue; }
        fun.graded++;
        let grade = g.grade; if (counter && grade === "A") grade = "B";
        const cand = { s, tg, g: { ...g, grade }, bias, dir, counter };
        if (!best || cand.g.score > best.g.score || (cand.g.score === best.g.score && cand.s.mssIdx > best.s.mssIdx)) best = cand;
      }
      continue;
    }
    for (const s of buildSetups(ctx, dir)) {
      if (s.rejected) { rejects.push(s.rejected); continue; }
      const tg = targets(ctx, s); if (tg.rejected) { rejects.push(tg.rejected); continue; }
      const bias = { d1: bD.dir, h4: b4.dir, discount: dir === 1 ? s.entry < rMid : s.entry > rMid };
      const g = gradeOf(ctx, s, tg, bias); if (!g.grade) { rejects.push(`score ${g.score} below ${o.minScore}`); continue; }
      fun.graded++;
      let grade = g.grade; if (b4.dir === -dir && grade === "A") grade = "B";
      if (counter) { if (grade === "A") grade = "B"; if (o.counterTrend === "on" && grade === "B") grade = "C"; g.pts.push(`counter-trend: Daily is ${bD.dir === 1 ? "up" : "down"}${b4.dir === dir ? ", H4 agrees" : ""} (grade capped ${grade})`); } // fighting the H4 trend caps the grade
      const cand = { s, tg, g: { ...g, grade }, bias, dir, counter };
      if (!best || cand.g.score > best.g.score || (cand.g.score === best.g.score && cand.s.mssIdx > best.s.mssIdx)) best = cand;
    }
    if (o.pullback && (bD.dir === dir || (bD.dir === 0 && b4.dir === dir))) { // model 2: only with the trend
      for (const s of buildPullbacks(ctx, dir)) {
        if (s.rejected) { rejects.push(s.rejected); continue; }
        const tg = targets(ctx, s); if (tg.rejected) { rejects.push(tg.rejected); continue; }
        const bias = { d1: bD.dir, h4: b4.dir, discount: dir === 1 ? s.entry < rMid : s.entry > rMid };
        const g = gradeOfPullback(ctx, s, tg, bias); if (!g.grade) { rejects.push(`score ${g.score} below ${o.minScore}`); continue; }
        fun.graded++;
        const cand = { s, tg, g, bias, dir, counter: false };
        if (!best || cand.g.score > best.g.score || (cand.g.score === best.g.score && cand.s.mssIdx > best.s.mssIdx)) best = cand;
      }
    }
  }
  { const tally = {}; for (const r of rejects) { const k = String(r).replace(/\(.*?\)/g, "").replace(/[0-9.]+/g, "#").trim(); tally[k] = (tally[k] || 0) + 1; } fun.rej = tally; }
  if (!best) return { pair, skipped: true, reason: rejects.length ? [...new Set(rejects)].slice(0, 3).join("; ") : "No sweep + structure shift + zone setup in the last " + o.sweepWin + " candles", details: { bias: { d1: bD.note, h4: b4.note } }, funnel: fun };

  const { s, tg, g } = best, dirTxt = s.dir === 1 ? "bullish" : "bearish", rr2 = Math.abs(tg.tp2.price - s.entry) / s.risk;
  const f = (x) => Number(x.toFixed(5)), planTp = (t) => (t ? { price: tidy(t.price), rr: Number(t.rr.toFixed(2)), basis: t.kind } : null);
  const plan = {
    detectedAt: tms(c[n - 1].time), entryType: s.entryMode || "limit", limitPrice: s.limitPrice != null ? tidy(s.limitPrice) : null, entryNote: s.entryNote || "", entryPrice: tidy(s.entry), fillBuf: tidy(atr[n - 1] * 0.03), entryFrac: fr_of(o), zone: [tidy(s.zone.lo), tidy(s.zone.hi)], zoneType: s.zone.type, ...(s.missPx != null ? { missPrice: tidy(s.missPx) } : {}), stopLoss: tidy(s.sl), riskATR: Number((s.risk / atr[n - 1]).toFixed(2)),
    tp1: planTp(tg.tp1), tp2: planTp(tg.tp2), tp3: planTp(tg.tp3), management: tg.tp3 ? "TP1: close 1/3 and move SL to entry · TP2: close 1/3 and move SL to TP1 · TP3: close the runner" : "TP1: close 1/2 and move SL to entry · TP2: close the rest", validBars: o.validBars,
  };
  const lastT = tms(c[n - 1].time);
  const reasoning = {
    htfBias: { direction: bD.dir === 1 ? "bullish" : bD.dir === -1 ? "bearish" : b4.dir === 1 ? "bullish" : b4.dir === -1 ? "bearish" : "ranging", basis: `Daily: ${bD.note}. H4: ${b4.note}.` },
    session: { name: g.session, inKillZone: KILL.includes(g.session) },
    structureShift: RULE_MODELS.includes(s.model) ? { type: "Rule trigger", direction: dirTxt, brokenLevel: f(s.ref.price), detail: s.headText } : s.model === "crt" || s.model === "msnr" ? { type: "MSS", direction: dirTxt, brokenLevel: f(s.ref.price), detail: `After the ${s.model === "crt" ? "raid of the H4 candle range" : "touch of the level"}, a candle closed ${s.dir === -1 ? "below" : "above"} the raid candle at ${f(s.ref.price)}: the move against the level is confirmed.` } : s.model === "asian" ? { type: "MSS", direction: dirTxt, brokenLevel: f(s.ref.price), detail: `After the raid, a candle closed ${s.dir === -1 ? "below" : "above"} the raid candle at ${f(s.ref.price)}: the sweep of the Asian range is over.` } : s.model === "pullback" || s.model === "sb" || s.model === "trendob" ? { type: "BOS", direction: dirTxt, brokenLevel: f(s.ref.price), detail: `Price closed ${s.dir === -1 ? "below" : "above"} the swing at ${f(s.ref.price)} with the trend${s.disp ? " and strong displacement" : ""}; waiting for the pullback into the zone.` } : { type: "MSS", direction: dirTxt, brokenLevel: f(s.ref.price), detail: `After the sweep, a candle closed ${s.dir === -1 ? "below" : "above"} the last internal swing at ${f(s.ref.price)} ${s.disp ? "with strong displacement" : "(weak displacement)"}.` },
    liquiditySweep: s.model === "pullback" || s.model === "trendob" || RULE_MODELS.includes(s.model) || (s.model === "sb" && !s.swept) ? null : { direction: dirTxt, sweptPrice: f(s.pool.price), poolType: s.dir === -1 ? "buy_side" : "sell_side", detail: `Price went ${s.dir === -1 ? "above" : "below"} ${f(s.pool.price)} (${POOL_LABEL[s.pool.kind] || s.pool.kind}) to ${f(s.extPx)} and closed back ${s.dir === -1 ? "below" : "above"} it — resting stops were taken.` },
    orderBlock: s.ob ? { direction: dirTxt, zone: [f(s.zone.lo), f(s.zone.hi)], detail: `Order block at the origin of the move.` } : null,
    fvg: s.fvg ? { direction: dirTxt, zone: [f(s.zone.lo), f(s.zone.hi)], detail: `Fair value gap left by the displacement leg.` } : null,
    breaker: s.brk ? { direction: dirTxt, zone: [f(s.brk.lo), f(s.brk.hi)], detail: `Order block that price closed through, so it flipped into a ${dirTxt} breaker; it overlaps the fair value gap.` } : null,
    riskReward: { planned: Number(rr2.toFixed(2)), minimumRequired: o.minRR, meetsMinimum: rr2 >= o.minRR },
    ...(s.sbWindow ? { sbWindow: s.sbWindow } : {}),
    ...(s.range ? { asianRange: { high: f(s.range.hi), low: f(s.range.lo) } } : {}),
    ...(s.levelRef ? { levelRef: s.levelRef } : {}),
    plan, score: g.score, scoreMax: g.max ?? (s.model === "sb" ? 10 : 12), scorePoints: g.pts, counterTrend: !!best.counter,
    lifecycle: { state: s.state, createdAt: new Date().toISOString(), notified: {} },
    gradeExplanation: `${s.model === "pullback" ? "Trend pullback · " : s.model === "sb" ? "Silver Bullet · " : s.model === "asian" ? "Asian range sweep · " : s.model === "trendob" ? "Trend order block · " : s.model === "crt" ? "CRT · " : s.model === "msnr" ? "MSNR · " : RULE_MODELS.includes(s.model) ? `${RULE_NAME[s.model]} · ` : ""}Grade ${g.grade} · score ${g.score}/${g.max ?? (s.model === "sb" ? 10 : 12)}. ${g.pts.join(" · ")}.${tg.note ? " Note: " + tg.note + "." : ""}`,
  };
  return {
    pair, skipped: false, direction: dirTxt, grade: g.grade, model: s.model === "pullback" ? "pullback" : s.model === "sb" ? "silver_bullet" : s.model === "asian" ? "asian_sweep" : s.model === "trendob" ? "trend_ob" : s.model === "crt" ? "crt_range" : s.model === "msnr" ? "msnr_level" : RULE_MODELS.includes(s.model) ? RULE_MODEL_NAME[s.model] : s.unicorn ? "unicorn" : "sweep_mss_poi", htfBias: reasoning.htfBias.direction, session: g.session,
    entry: tidy(s.entry), stopLoss: tidy(s.sl), takeProfit: tidy(tg.tp2.price), plannedRR: Number(rr2.toFixed(2)),
    confluences: g.pts.map((x) => x.replace(/^\+\d+ /, "")).concat([`${s.entryMode === "market" ? "Market entry about" : "Limit entry"} ${tidy(s.entry)} in ${s.zone.type} ${tidy(s.zone.lo)}–${tidy(s.zone.hi)}`, `TP1 ${plan.tp1.price} (1R) · TP2 ${plan.tp2.price} (${plan.tp2.rr}R, ${plan.tp2.basis})${plan.tp3 ? ` · TP3 ${plan.tp3.price} (${plan.tp3.rr}R)` : ""}`]),
    reasoning, funnel: fun, candleTime: tms(c[s.mssIdx].time), state: s.state, plan, atr: atr[n - 1], lastCandleTime: lastT,
  };
}

module.exports = { sbWindow, staleReason, analyze, TF_SEC, atrSeries, pivots, biasOf, buildPools, targets, findFvgs, unbrokenSince, tidy, tms, KILL, fr_of };
