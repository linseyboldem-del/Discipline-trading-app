// Ports of John's three Pine Script indicators (Karyptoc) to the chart's drawing format.
//   bars: [{time (unix s, MT5 server clock), open, high, low, close, volume?}]
// All logic runs bar-by-bar on closed candles, the way the Pine scripts do (no repainting).
// Higher-timeframe data is built by grouping the candles already on the chart, so a level
// or trend from a timeframe can only be as deep as the history that is loaded.
const DAY = 86400, WEEK = 7 * DAY;
const EMPTY = () => ({ lines: [], levels: [], zones: [], markers: [], segments: [] });

// ───────────────────────────── helpers ─────────────────────────────
const num = (v) => v != null && Number.isFinite(v);
function chartSecs(bars) {
  const d = [];
  for (let i = Math.max(1, bars.length - 60); i < bars.length; i++) { const x = bars[i].time - bars[i - 1].time; if (x > 0) d.push(x); }
  d.sort((a, b) => a - b);
  return d.length ? d[Math.floor(d.length / 2)] : 3600;
}
function emaArr(vals, n) {
  const k = 2 / (n + 1), out = new Array(vals.length).fill(null); let prev = null;
  vals.forEach((v, i) => { prev = prev == null ? v : v * k + prev * (1 - k); out[i] = i >= n - 1 ? prev : null; });
  return out;
}
const closes = (bars) => bars.map((b) => b.close);
function atrArr(bars, n = 14) {
  const out = new Array(bars.length).fill(null); let r = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i], tr = i === 0 ? b.high - b.low : Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close));
    if (i < n) { r = (r || 0) + tr / n; if (i === n - 1) out[i] = r; } else { r = (r * (n - 1) + tr) / n; out[i] = r; }
  }
  return out;
}
// pivot confirmed at bar i (centre at i-len) – same as ta.pivothigh/low(src, len, len)
function pivots(arr, len, isHigh) {
  const out = new Array(arr.length).fill(null);
  for (let i = 2 * len; i < arr.length; i++) {
    const c = i - len, v = arr[c]; let ok = true;
    for (let j = c - len; j < c && ok; j++) if (isHigh ? arr[j] >= v : arr[j] <= v) ok = false;
    for (let j = c + 1; j <= c + len && ok; j++) if (isHigh ? arr[j] > v : arr[j] < v) ok = false;
    if (ok) out[i] = v;
  }
  return out;
}
const bucketKey = (t, secs) => (secs === WEEK ? Math.floor((t - 4 * DAY) / WEEK) * WEEK + 4 * DAY : Math.floor(t / secs) * secs);
// group the chart's candles into higher-timeframe candles; idx[i] = bucket index of bar i
function aggregate(bars, secs) {
  const buckets = [], idx = new Array(bars.length);
  bars.forEach((b, i) => {
    const k = bucketKey(b.time, secs), last = buckets[buckets.length - 1];
    if (last && last.t === k) { last.h = Math.max(last.h, b.high); last.l = Math.min(last.l, b.low); last.c = b.close; last.end = i; }
    else buckets.push({ t: k, o: b.open, h: b.high, l: b.low, c: b.close, start: i, end: i });
    idx[i] = buckets.length - 1;
  });
  return { buckets, idx };
}
function htfBias(bars, secs, len = 50) {            // previous completed candle: close vs EMA
  const a = aggregate(bars, secs), e = emaArr(a.buckets.map((b) => b.c), len);
  return (i) => { const k = a.idx[i] - 1; return k >= 0 && num(e[k]) ? (a.buckets[k].c > e[k] ? 1 : a.buckets[k].c < e[k] ? -1 : 0) : 0; };
}
const nyHour = (t) => ((((t - 7 * 3600) % DAY) + DAY) % DAY) / 3600;       // server clock = New York + 7 h
function dayHL(bars) {
  const m = new Map(); bars.forEach((b) => { const d = Math.floor(b.time / DAY) * DAY, r = m.get(d); if (r) { r.h = Math.max(r.h, b.high); r.l = Math.min(r.l, b.low); } else m.set(d, { h: b.high, l: b.low }); });
  return m;
}
function prevDayAt(bars) {                           // per bar: previous trading day's high/low
  const m = dayHL(bars), days = [...m.keys()].sort((a, b) => a - b), pos = new Map(days.map((d, i) => [d, i]));
  return (i) => { const d = Math.floor(bars[i].time / DAY) * DAY, p = pos.get(d); return p > 0 ? m.get(days[p - 1]) : null; };
}
function vwapArr(bars, keyFn) {
  const out = []; let cum = 0, vol = 0, k = null;
  bars.forEach((b) => { const kk = keyFn(b.time); if (kk !== k) { k = kk; cum = 0; vol = 0; } const v = b.volume > 0 ? b.volume : 1; cum += ((b.high + b.low + b.close) / 3) * v; vol += v; out.push(cum / vol); });
  return out;
}
const monthKey = (t) => { const d = new Date(t * 1000); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
const lineOf = (key, color, width, data, style) => ({ key, color, width, style, data: data.filter((d) => num(d.value)) });
const fmt = (v) => (Math.abs(v) >= 100 ? v.toFixed(2) : v.toFixed(5).replace(/0+$/, "").replace(/\.$/, ""));
const GREEN = "#26a69a", RED = "#ef5350", BLUE = "#2962ff";

// ═════════════════════════════════════════════════════════════════════
// 1. K-PRECISION — liquidity sweep → EMA 9/21 shift
// ═════════════════════════════════════════════════════════════════════
export function kPrecision(bars, p, ctx) {
  const out = EMPTY(), n = bars.length, tf = chartSecs(bars), intraday = tf < DAY;
  const atr = atrArr(bars), c = closes(bars), eF = emaArr(c, p.fast), eS = emaArr(c, p.slow), e200 = emaArr(c, 200);
  const auto = tf <= 300 ? 3600 : tf <= 1800 ? 14400 : tf <= 14400 ? DAY : WEEK;
  const htfSec = [auto, 3600, 14400, DAY, WEEK][p.htf] || auto;
  const htfName = htfSec === 3600 ? "1H" : htfSec === 14400 ? "4H" : htfSec === DAY ? "Daily" : "Weekly";
  // HTF trend: previous COMPLETED higher-timeframe candle, close vs EMA. Real HTF candles from the server when we have them.
  const ext = ctx?.htf?.[htfSec];
  let bias;
  if (ext && ext.length >= 5 && htfSec !== WEEK) {
    const he = emaArr(ext.map((b) => b.close), p.htfLen); let k = -1;
    const pos = new Array(n);
    for (let i = 0; i < n; i++) { const cur = bucketKey(bars[i].time, htfSec); while (k + 1 < ext.length && ext[k + 1].time < cur) k++; pos[i] = k; }
    bias = (i) => { const q = pos[i]; return q >= 0 && num(he[q]) ? (ext[q].close > he[q] ? 1 : ext[q].close < he[q] ? -1 : 0) : 0; };
  } else bias = htfBias(bars, htfSec, p.htfLen);
  const vwMode = tf <= 1800 ? "Session" : tf <= 14400 ? "Week" : "Month";
  const vw = vwapArr(bars, tf <= 1800 ? (t) => Math.floor(t / DAY) : tf <= 14400 ? (t) => bucketKey(t, WEEK) : monthKey);
  const pd = prevDayAt(bars), piv = p.swing, pl = pivots(bars.map((b) => b.low), piv, false), ph = pivots(bars.map((b) => b.high), piv, true);
  const lo10 = (i) => Math.min(...bars.slice(Math.max(0, i - 9), i + 1).map((b) => b.low)), hi10 = (i) => Math.max(...bars.slice(Math.max(0, i - 9), i + 1).map((b) => b.high));
  const minGrade = p.minGrade, gradeOK = (s) => minGrade <= 0 || (minGrade === 1 && s >= 70) || (minGrade >= 2 && s >= 90), gradeOf = (s) => (s >= 90 ? "A+" : s >= 70 ? "A" : "B");
  const inLonAt = (i) => { const h = nyHour(bars[i].time); return h >= 2 && h < 5; }, inNyAt = (i) => { const h = nyHour(bars[i].time); return h >= 7 && h < 11; };

  let ssl = [], bsl = [], pdlTaken = false, pdhTaken = false, curDay = null;
  let bPend = null, sPend = null, bSw = null, sSw = null, lastSig = -1e9, lastOpenTxt = "—", lastResult = "—", lastBNow = -1, lastSNow = -1;
  const open = [], done = [], texts = (out.texts = []), sigDays = [];
  const st = { nAll: 0, netR: 0, nW: 0, nW1: 0, nW2: 0, nWF: 0, netRW: 0, nC: 0, nC1: 0, nC2: 0, nCF: 0, netRC: 0, gAp: 0, rAp: 0, gA: 0, rA: 0, gB: 0, rB: 0, skip: 0 };
  const chip = (time, price, text, bg, pos, extra = {}) => texts.push({ time, price, text, bg, color: "#fff", pos, fs: 9, ...extra });

  const t = (i) => bars[i].time;
  for (let i = 1; i < n; i++) {
    const b = bars[i], A = atr[i] ?? (b.high - b.low);
    const day = Math.floor(b.time / DAY); if (day !== curDay) { curDay = day; pdlTaken = false; pdhTaken = false; }
    // 1. manage open trades
    for (let k = open.length - 1; k >= 0; k--) {
      const tr = open[k]; if (i <= tr.start) continue;
      let fin = false, exitPx = null, res = "";
      const hitStop = tr.dir === 1 ? b.low <= tr.stop : b.high >= tr.stop;
      if (hitStop) { fin = true; exitPx = tr.stop; res = tr.stage === 0 ? "SL" : `TP${tr.stage} → stopped`; }
      else {
        const hit = (px) => (tr.dir === 1 ? b.high >= px : b.low <= px);
        const reach = tr.goal === 3 && hit(tr.tp3) ? 3 : hit(tr.tp2) ? 2 : hit(tr.tp1) ? 1 : 0;
        if (reach > tr.stage) {
          tr.stage = reach;
          if (p.be === 0) tr.stop = tr.stage >= 2 ? tr.tp1 : tr.entry; else if (p.be === 1 && tr.stage >= 2) tr.stop = tr.entry;
        }
        if (tr.stage >= tr.goal) { fin = true; exitPx = tr.goal === 3 ? tr.tp3 : tr.tp2; res = `TP${tr.goal} full target`; }
        else if (i - tr.start >= p.maxBars) { fin = true; exitPx = b.close; res = "Time exit" + (tr.stage > 0 ? ` (TP${tr.stage})` : ""); }
      }
      if (fin) {
        const part = 1 / tr.goal, tps = [tr.tp1, tr.tp2, tr.tp3]; let rr = 0;
        for (let q = 1; q <= tr.goal; q++) if (tr.stage >= q) rr += (part * Math.abs(tps[q - 1] - tr.entry)) / tr.risk;
        rr += (1 - tr.stage * part) * (((exitPx - tr.entry) * tr.dir) / tr.risk);
        tr.endI = i; tr.rr = rr; tr.res = res; done.push(tr); open.splice(k, 1);
        st.nAll++; st.netR += rr;
        if (tr.grade === "A+") { st.gAp++; st.rAp += rr; } else if (tr.grade === "A") { st.gA++; st.rA += rr; } else { st.gB++; st.rB += rr; }
        if (tr.aligned) { st.nW++; st.netRW += rr; if (tr.stage >= 1) st.nW1++; if (tr.stage >= 2) st.nW2++; if (tr.stage >= tr.goal) st.nWF++; }
        else { st.nC++; st.netRC += rr; if (tr.stage >= 1) st.nC1++; if (tr.stage >= 2) st.nC2++; if (tr.stage >= tr.goal) st.nCF++; }
        const txt = `${res}  ${rr >= 0 ? "+" : ""}${(Math.round(rr * 100) / 100).toString()}R`;
        lastResult = `${tr.dir === 1 ? "LONG" : "SHORT"} ${txt}`;
        chip(t(i), tr.dir === 1 ? b.high : b.low, `${rr >= 0 ? "✓" : "✗"} ${txt}`, rr >= 0 ? "#089981" : "#f23645", tr.dir === 1 ? "above" : "below", { fs: 10 });
      }
    }
    // 2. liquidity levels
    if (pl[i] != null) { ssl.push({ lv: pl[i], bar: i - piv }); if (ssl.length > 8) ssl.shift(); }
    if (ph[i] != null) { bsl.push({ lv: ph[i], bar: i - piv }); if (bsl.length > 8) bsl.shift(); }
    let takenL = null, takenH = null;
    for (let q = ssl.length - 1; q >= 0; q--) if (b.low < ssl[q].lv) { if (!takenL || ssl[q].lv > takenL.lv) takenL = { lv: ssl[q].lv, from: ssl[q].bar, src: "swing low" }; ssl.splice(q, 1); }
    const P = p.usePD && intraday ? pd(i) : null;
    if (P && !pdlTaken && b.low < P.l) { pdlTaken = true; if (!takenL || P.l > takenL.lv) takenL = { lv: P.l, from: null, src: "previous-day low" }; }
    for (let q = bsl.length - 1; q >= 0; q--) if (b.high > bsl[q].lv) { if (!takenH || bsl[q].lv < takenH.lv) takenH = { lv: bsl[q].lv, from: bsl[q].bar, src: "swing high" }; bsl.splice(q, 1); }
    if (P && !pdhTaken && b.high > P.h) { pdhTaken = true; if (!takenH || P.h < takenH.lv) takenH = { lv: P.h, from: null, src: "previous-day high" }; }
    // 3. sweep confirmation (take the level, then CLOSE back within N candles)
    if (takenL && !bPend) bPend = { lv: takenL.lv, bar: i, ext: b.low, from: takenL.from, src: takenL.src };
    let bNow = false, sNow = false;
    if (bPend) {
      bPend.ext = Math.min(bPend.ext, b.low);
      if (b.close > bPend.lv) {
        bNow = true; bSw = { bar: i, ext: bPend.ext, src: bPend.src };
        out.segments.push({ t1: t(bPend.from ?? Math.max(0, bPend.bar - 5)), t2: t(i), price: bPend.lv, color: GREEN, style: 3, text: "", sw: 1, opacity: 0.7 });
        chip(t(i), bPend.ext, bPend.src === "previous-day low" ? "✕ PDL" : "✕ SSL", GREEN, "below", { bgOp: 0.45, fs: 8, sw: 1 });
        bPend = null;
      } else if (i - bPend.bar >= p.reclaim - 1) bPend = null;
    }
    if (bSw && !bNow && b.close < bSw.ext) bSw = null;
    if (takenH && !sPend) sPend = { lv: takenH.lv, bar: i, ext: b.high, from: takenH.from, src: takenH.src };
    if (sPend) {
      sPend.ext = Math.max(sPend.ext, b.high);
      if (b.close < sPend.lv) {
        sNow = true; sSw = { bar: i, ext: sPend.ext, src: sPend.src };
        out.segments.push({ t1: t(sPend.from ?? Math.max(0, sPend.bar - 5)), t2: t(i), price: sPend.lv, color: RED, style: 3, text: "", sw: 1, opacity: 0.7 });
        chip(t(i), sPend.ext, sPend.src === "previous-day high" ? "✕ PDH" : "✕ BSL", RED, "above", { bgOp: 0.45, fs: 8, sw: 1 });
        sPend = null;
      } else if (i - sPend.bar >= p.reclaim - 1) sPend = null;
    }
    if (sSw && !sNow && b.close > sSw.ext) sSw = null;
    if (bNow) lastBNow = i; if (sNow) lastSNow = i;
    // 4. signals
    if (eF[i] == null || eS[i] == null || eF[i - 1] == null || eS[i - 1] == null) continue;
    const crossUp = eF[i - 1] <= eS[i - 1] && eF[i] > eS[i], crossDn = eF[i - 1] >= eS[i - 1] && eF[i] < eS[i];
    const cd = i - lastSig >= p.cool, inLon = inLonAt(i), inNy = inNyAt(i), inSess = inLon || inNy;
    const bRecent = bSw && i - bSw.bar <= p.win, sRecent = sSw && i - sSw.bar <= p.win;
    const longRev = crossUp && bRecent, longCont = p.cont && bNow && eF[i] > eS[i] && b.close > eF[i];
    const shortRev = crossDn && sRecent, shortCont = p.cont && sNow && eF[i] < eS[i] && b.close < eF[i];
    const longRaw = p.needSweep ? longRev || longCont : crossUp, shortRaw = p.needSweep ? shortRev || shortCont : crossDn;
    let longSig = false;
    for (const dir of [1, -1]) {
      if (!(dir === 1 ? longRaw : shortRaw)) continue;
      if (dir === -1 && longSig) continue;
      const sw = dir === 1 ? bSw : sSw, rec = dir === 1 ? bRecent : sRecent, aligned = bias(i) === dir;
      let sl = dir === 1 ? (rec ? sw.ext : lo10(i)) - A * p.slBuf : (rec ? sw.ext : hi10(i)) + A * p.slBuf;
      if (dir === 1 ? b.close - sl < A * p.minRisk : sl - b.close < A * p.minRisk) sl = b.close - dir * A * p.minRisk;
      const rsk = Math.abs(b.close - sl);
      const pdSwept = rec && sw.src === (dir === 1 ? "previous-day low" : "previous-day high");
      const vwPts = (dir === 1 ? b.close > vw[i] : b.close < vw[i]) ? 10 : 0, score = 50 + (aligned ? 20 : 0) + vwPts + (num(e200[i]) && (dir === 1 ? b.close > e200[i] : b.close < e200[i]) ? 10 : 0) + (inSess ? 10 : 0) + (pdSwept ? 10 : 0);
      const counterOK = aligned || p.counter !== 0;
      if (!(cd && gradeOK(score) && counterOK && (!p.sessOnly || inSess) && rsk <= A * p.maxRisk)) { st.skip++; continue; }
      lastSig = i; if (dir === 1) longSig = true;
      sigDays.push(day);
      const g = gradeOf(score), goal = aligned || p.counter === 2 ? 3 : 2, e = b.close;
      const tp1 = e + dir * rsk * p.tp1, tp2 = e + dir * rsk * p.tp2, tp3 = goal === 3 ? e + dir * rsk * p.tp3 : tp2;
      chip(t(i), dir === 1 ? b.low - A * 0.35 : b.high + A * 0.35, `${dir === 1 ? "▲ BUY" : "▼ SELL"} ${g}`, aligned ? (dir === 1 ? "#089981" : "#f23645") : BLUE, dir === 1 ? "below" : "above", { fs: 10 });
      if (open.length < p.maxOpen) { open.push({ dir, start: i, entry: e, stop: sl, tp1, tp2, tp3, risk: rsk, stage: 0, goal, aligned, grade: g, endI: null }); lastOpenTxt = `${dir === 1 ? "LONG" : "SHORT"} ${g} @ ${fmt(e)}`; }
      if (dir === 1) bSw = null; else sSw = null;
    }
  }
  // sweep marks: only the recent ones, so the chart stays readable
  { const from = bars[Math.max(0, n - p.sweepBars)].time; out.segments = out.segments.filter((x) => !x.sw || x.t2 >= from); out.texts = texts.filter((x) => !x.sw || x.time >= from); }
  // position boxes (last N trades), drawn the way the Pine script draws them
  const lastT = bars[n - 1].time, all = [...done, ...open].sort((a, b) => a.start - b.start).slice(-p.keep);
  if (p.showPos) for (const tr of all) {
    const pc = tr.goal === 3 ? "#089981" : BLUE, tgt = tr.goal === 3 ? tr.tp3 : tr.tp2, t1 = bars[tr.start].time, t2 = tr.endI != null ? bars[tr.endI].time : lastT, r = tr.risk, R = (v) => (Math.abs(v - tr.entry) / r).toFixed(2).replace(/\.?0+$/, "");
    out.zones.push({ t1, t2, top: Math.max(tr.entry, tgt), bottom: Math.min(tr.entry, tgt), color: pc, label: "", fill: 0.18 });
    out.zones.push({ t1, t2, top: Math.max(tr.entry, tr.stop), bottom: Math.min(tr.entry, tr.stop), color: "#f23645", label: "", fill: 0.18 });
    out.segments.push({ t1, t2, price: tr.entry, color: "#787b86", width: 2 });
    out.segments.push({ t1, t2, price: tr.tp1, color: pc, style: 2, text: `TP1 ${fmt(tr.tp1)} (${R(tr.tp1)}R)`, chip: 1, opacity: 0.85 });
    if (tr.goal === 3) out.segments.push({ t1, t2, price: tr.tp2, color: pc, style: 2, text: `TP2 ${fmt(tr.tp2)} (${R(tr.tp2)}R)`, chip: 1, opacity: 0.85 });
    texts.push({ time: t1, price: tgt, text: `${tr.dir === 1 ? "LONG" : "SHORT"} ${tr.grade} - ${tr.aligned ? "with " + htfName + " trend" : "counter-trend"}\nEntry ${fmt(tr.entry)}\nTP${tr.goal} ${fmt(tgt)} (${R(tgt)}R) final`, bg: pc, color: "#fff", align: "start", pos: tr.dir === 1 ? "above" : "below", fs: 9 });
    texts.push({ time: t1, price: tr.stop, text: `SL ${fmt(tr.stop)} (-1R)`, bg: "#f23645", color: "#fff", align: "start", pos: tr.dir === 1 ? "below" : "above", fs: 9 });
  }
  out.texts = texts.filter((x) => !x.sw || x.time >= bars[Math.max(0, n - p.sweepBars)].time);
  // lines
  const mk = (arr) => arr.map((v, i) => ({ time: bars[i].time, value: v }));
  out.lines.push(lineOf("ef", "#00bcd4", 1, mk(eF)), lineOf("es", "#ff9800", 1, mk(eS)));
  out.fills = [{ pts: bars.map((b, i) => ({ time: b.time, a: eF[i], b: eS[i] })).filter((q) => num(q.a) && num(q.b)), up: "#089981", dn: "#f23645", op: 0.15 }];
  if (p.e200) out.lines.push(lineOf("e200", "#787b86", 2, mk(e200)));
  if (p.showVwap) out.lines.push(lineOf("vw", "#e6a100", 2, mk(vw)));
  if (p.showPD && intraday) {
    const hi = [], lo = []; for (let i = 0; i < n; i++) { const q = pd(i); if (q) { hi.push({ time: bars[i].time, value: q.h }); lo.push({ time: bars[i].time, value: q.l }); } }
    out.lines.push({ ...lineOf("pdh", "rgba(242,54,69,0.6)", 1, hi), step: true }, { ...lineOf("pdl", "rgba(8,153,129,0.6)", 1, lo), step: true });
  }
  if (p.showSess && intraday) {
    const bands = []; let cur = null;
    for (let i = 0; i < n; i++) { const kind = inLonAt(i) ? "L" : inNyAt(i) ? "N" : null; if (cur && cur.kind === kind && i - cur.last <= 1) { cur.t2 = bars[i].time; cur.last = i; } else { if (cur && cur.kind) bands.push(cur); cur = { kind, t1: bars[i].time, t2: bars[i].time, last: i }; } }
    if (cur && cur.kind) bands.push(cur);
    out.vbands = bands.map((x) => ({ t1: x.t1, t2: x.t2 + tf, color: x.kind === "L" ? "#2962ff" : "#089981", op: 0.06 }));
  }
  // dashboard (same rows as the Pine table)
  if (p.dash) {
    const cG = "#26a69a", cR = "#ef5350", cN = "#9598a1", cT = "#d1d4dc", cY = "#f7c948", cO = "#e6a100", i = n - 1, b = bars[i], hb = bias(i);
    const pct = (a, nn) => (nn > 0 ? Math.round((100 * a) / nn) + "%" : "—"), avg = (r, nn) => (nn > 0 ? (r >= 0 ? "+" : "") + (Math.round((r / nn) * 100) / 100) + "R/trade" : "—");
    const gr = (nm, nn, r) => `${nm} ${nn} (${nn > 0 ? (r >= 0 ? "+" : "") + r.toFixed(1) + "R" : "—"})`;
    const lastDay = Math.floor(b.time / DAY), nToday = sigDays.filter((d) => d === lastDay).length, bRec = bSw && i - bSw.bar <= p.win, sRec = sSw && i - sSw.bar <= p.win, lt = open[open.length - 1];
    const liq = bRec ? `SSL swept ${i - bSw.bar} candles ago → watching for BUY` : sRec ? `BSL swept ${i - sSw.bar} candles ago → watching for SELL` : bPend ? "Swing low taken — needs a close back above" : sPend ? "Swing high taken — needs a close back below" : "Waiting for a liquidity sweep";
    const inLon = inLonAt(i), inNy = inNyAt(i);
    out.panel = { title: `K-PRECISION · ${ctx?.pair || ""} · ${Math.round(tf / 60)}${tf >= DAY ? "→D" : ""}`, kv: true, w: 440, rows: [
      [`HTF ${htfName} trend`, hb > 0 ? "Bullish → BUYS are with-trend" : hb < 0 ? "Bearish → SELLS are with-trend" : "Flat", hb > 0 ? cG : hb < 0 ? cR : cN],
      [`EMA ${p.fast}/${p.slow}`, eF[i] > eS[i] ? `Bullish (${p.fast} above ${p.slow})` : `Bearish (${p.fast} below ${p.slow})`, eF[i] > eS[i] ? cG : cR],
      [`VWAP (${vwMode})`, b.close > vw[i] ? "Price above" : "Price below", b.close > vw[i] ? cG : cR],
      ["Session", !intraday ? "—" : inLon ? "London" : inNy ? "New York" : "Outside main sessions", inLon || inNy ? cO : cN],
      ["Liquidity", liq, bRec || sRec ? cY : cN],
      ["Open positions", open.length === 0 ? "Flat" : `${open.length} open · latest ${lastOpenTxt}`, open.length ? cO : cN],
      ["Latest levels", lt ? `E ${fmt(lt.entry)} · SL ${fmt(lt.stop)} · TP1 ${fmt(lt.tp1)} · TP2 ${fmt(lt.tp2)}${lt.goal === 3 ? " · TP3 " + fmt(lt.tp3) : " (final)"}` : "—", lt ? cT : cN],
      ["Signals today", String(nToday), cT],
      ["With-trend", `${st.nW} trades · TP1 ${pct(st.nW1, st.nW)} · TP2 ${pct(st.nW2, st.nW)} · TP3 ${pct(st.nWF, st.nW)} · ${avg(st.netRW, st.nW)}`, st.nW === 0 ? cN : st.netRW >= 0 ? cG : cR],
      ["Counter-trend", p.counter === 0 && st.nC === 0 ? "Blocked (setting)" : `${st.nC} trades · TP1 ${pct(st.nC1, st.nC)} · TP2 ${pct(st.nC2, st.nC)} · final ${pct(st.nCF, st.nC)} · ${avg(st.netRC, st.nC)}`, st.nC === 0 ? cN : st.netRC >= 0 ? cG : cR],
      ["By grade", `${gr("A+", st.gAp, st.rAp)} · ${gr("A", st.gA, st.rA)} · ${gr("B", st.gB, st.rB)}`, cT],
      ["All trades", `${st.nAll} · net ${st.netR >= 0 ? "+" : ""}${(Math.round(st.netR * 100) / 100)}R · ${avg(st.netR, st.nAll)}`, st.nAll === 0 ? cN : st.netR >= 0 ? cG : cR],
      ["Verdict", st.nAll < 20 ? "Too few trades to judge yet" : st.netR > 0 ? `Profitable on this chart (avg ${avg(st.netR, st.nAll)})` : "Not profitable here — try another timeframe / higher grade", st.nAll < 20 ? cN : st.netR > 0 ? cG : cR],
      ["Last · skipped", `${lastResult} · ${st.skip} skipped`, cN],
    ] };
  }
  out.note = `K-Precision · trend filter ${htfName}${ext && ext.length >= 5 ? " (real candles)" : " (built from loaded candles)"}`;
  return out;
}

// ═════════════════════════════════════════════════════════════════════
// 2. MALAYSIAN SnR LITE — line-chart pivot closes, MISS / fresh-touch rules, breakout + retest
// ═════════════════════════════════════════════════════════════════════
const TFS = [
  { n: "W", secs: WEEK, col: "#7C3AED", key: "w" }, { n: "D", secs: DAY, col: "#2563EB", key: "d" }, { n: "4H", secs: 14400, col: "#DC2626", key: "h4" },
  { n: "1H", secs: 3600, col: "#EA580C", key: "h1" }, { n: "15m", secs: 900, col: "#DB2777", key: "m15" },
];
// previous COMPLETED higher-timeframe candle: close vs EMA, using real server candles when we have them
function htfBiasX(bars, secs, len, ext, tf) {
  if (!ext || ext.length < 5 || secs === tf) return htfBias(bars, secs, len);
  const he = emaArr(ext.map((b) => b.close), len), n = bars.length, pos = new Array(n); let k = -1;
  for (let i = 0; i < n; i++) { const cur = bucketKey(bars[i].time, secs); while (k + 1 < ext.length && ext[k + 1].time < cur) k++; pos[i] = k; }
  return (i) => { const q = pos[i]; return q >= 0 && num(he[q]) ? (ext[q].close > he[q] ? 1 : ext[q].close < he[q] ? -1 : 0) : 0; };
}
export function snrLite(bars, p, ctx) {
  const out = EMPTY(), n = bars.length, tf = chartSecs(bars), atr = atrArr(bars), STR = p.strength, texts = (out.texts = []);
  // candles of every SnR timeframe: real server candles when we have them, otherwise built from the chart candles
  const series = (x) => {
    if (!p[x.key] || x.secs < tf) return null;
    let bk = null;
    if (x.secs !== tf) {
      if (x.secs === WEEK) { const d = ctx?.htf?.[DAY]; if (d && d.length >= 10) bk = aggregate(d, WEEK).buckets; }
      else { const e = ctx?.htf?.[x.secs]; if (e && e.length >= 10) bk = e.map((b) => ({ t: b.time, o: b.open, h: b.high, l: b.low, c: b.close })); }
    }
    if (bk) { const idx = new Array(n); let k = -1; for (let i = 0; i < n; i++) { while (k + 1 < bk.length && bk[k + 1].t <= bars[i].time) k++; idx[i] = k; } return { buckets: bk, idx, ext: true }; }
    return aggregate(bars, x.secs);
  };
  const aggs = TFS.map(series);
  const bD = htfBiasX(bars, DAY, 50, ctx?.htf?.[DAY], tf), b4 = htfBiasX(bars, 14400, 50, ctx?.htf?.[14400], tf);
  const biasUp = (i) => bD(i) === 1 && b4(i) === 1, biasDn = (i) => bD(i) === -1 && b4(i) === -1;
  const auto = !p.prof, useBias = auto ? tf < 3600 || tf >= 14400 : !!p.bias, minLvlSecs = auto ? (tf < 3600 ? 3600 : tf) : p.htfOnly ? tf + 1 : tf;
  const pivH = [], pivL = [];
  aggs.forEach((a, ti) => { if (!a) return; const cs = a.buckets.map((b) => b.c); pivH[ti] = pivots(cs, STR, true); pivL[ti] = pivots(cs, STR, false); });
  const snr = [];
  const add = (price, isRes, tfi, gap, missed, used, t1, born) => {
    const same = snr.filter((s) => s.tfi === tfi && s.isRes === isRes);
    if (same.length >= p.keepN) snr.splice(snr.indexOf(same[0]), 1);
    snr.push({ price, isRes, tfi, gap, fresh: !used, missed, flipped: false, born, t1 });
  };
  // a new candle of timeframe ti opened (index k): break/flip with the closed candle, MISS for untouched levels, then new levels
  const event = (ti, k, i, warm) => {
    const a = aggs[ti], bk = a.buckets, c1 = bk[k - 1]?.c;
    if (warm && k >= 1) { const pv = bk[k - 1]; for (const L of snr) if (L.tfi === ti && (L.isRes ? pv.h >= L.price : pv.l <= L.price)) L.fresh = false; }
    for (let q = snr.length - 1; q >= 0; q--) {
      const L = snr[q]; if (L.tfi !== ti) continue;
      const brk = c1 != null && (L.isRes ? c1 > L.price : c1 < L.price);
      if (brk) { if (p.flip && !L.flipped) { L.isRes = !L.isRes; L.born = i; L.flipped = true; L.fresh = true; L.missed = false; } else snr.splice(q, 1); }
      else if (!L.missed && L.born < i) L.missed = true;
    }
    const pc = k - 1 - STR;
    if (pc >= 0 && pivH[ti][k - 1] != null) { const lv = bk[pc].c, rest = bk.slice(pc + 2, k); add(lv, true, ti, false, STR >= 2 && rest.some((x) => x.h < lv), STR >= 2 && rest.some((x) => x.h >= lv), bk[pc].t, i); }
    if (pc >= 0 && pivL[ti][k - 1] != null) { const lv = bk[pc].c, rest = bk.slice(pc + 2, k); add(lv, false, ti, false, STR >= 2 && rest.some((x) => x.l > lv), STR >= 2 && rest.some((x) => x.l <= lv), bk[pc].t, i); }
    if (p.gap && k >= 2) { // gap SnR: two big same-direction candles in a row → the close of the first one
      const j = k - 1; if (j >= 20) {
        let s = 0; for (let q = j - 19; q <= j; q++) s += Math.abs(bk[q].c - bk[q].o); const bav = s / 20, big = Math.abs(bk[j].c - bk[j].o) >= bav * p.gapk && Math.abs(bk[j - 1].c - bk[j - 1].o) >= bav * p.gapk;
        if (big && bk[j - 1].c > bk[j - 1].o && bk[j].c > bk[j].o) add(bk[j - 1].c, false, ti, true, false, false, bk[j].t, i);
        if (big && bk[j - 1].c < bk[j - 1].o && bk[j].c < bk[j].o) add(bk[j - 1].c, true, ti, true, false, false, bk[j].t, i);
      }
    }
  };
  // history before the first chart candle (so levels formed earlier are still known)
  aggs.forEach((a, ti) => { if (!a) return; const k0 = Math.max(a.idx[0], 0); for (let k = 1; k <= k0; k++) event(ti, k, -100000 + k, true); });
  let swH = null, swHb = 0, swL = null, swLb = 0;
  const phS = pivots(bars.map((b) => b.high), p.swlen, true), plS = pivots(bars.map((b) => b.low), p.swlen, false);
  const dbg = { touchB: 0, touchS: 0, goL: 0, goS: 0, biasBlock: 0, gradeBlock: 0, riskBlock: 0 };
  let pb = { st: 0 }, ps = { st: 0 }, trade = null, lastEnd = -1e9; const done = [];
  const minGrade = ["C", "B", "A", "A+"][p.minGrade] || "C", grank = (g) => ({ "A+": 4, A: 3, B: 2, C: 1 })[g];
  const grade = (s) => (s >= 8 ? "A+" : s >= 6 ? "A" : s >= 4 ? "B" : "C");
  const score = (tfi, sw, cnt, biasOk, wickOk, eng) => 4 - tfi + (sw ? 2 : 0) + (biasOk ? 2 : 0) + (cnt >= 2 ? 1 : 0) + (wickOk ? 1 : 0) + (eng ? 1 : 0);
  const mode = p.entry, touchMode = mode === 1;
  const mark = (isBuy, i, tfi, lvl, t1, sw, seg) => {
    const col = TFS[tfi].col, b = bars[i];
    if (seg) out.segments.push({ t1, t2: b.time, price: lvl, color: col, width: 1 });
    texts.push({ time: b.time, price: isBuy ? b.low : b.high, text: "◯", color: col, pos: isBuy ? "below" : "above", fs: 13 });
    if (sw) { const sb = isBuy ? swLb : swHb, sp = isBuy ? swL : swH; out.segments.push({ t1: bars[Math.max(sb, 0)].time, t2: b.time, price: sp, color: col, style: 3, opacity: 0.7 }); texts.push({ time: bars[Math.max(sb, 0)].time, price: sp, text: "✕", color: col, pos: isBuy ? "below" : "above", fs: 13 }); }
  };

  for (let i = 1; i < n; i++) {
    const b = bars[i], A = atr[i] ?? b.high - b.low, tol = A * p.tol;
    if (phS[i] != null) { swH = phS[i]; swHb = i - p.swlen; } if (plS[i] != null) { swL = plS[i]; swLb = i - p.swlen; }
    const sweepHi = swH != null && i - swHb <= p.swmax && b.high > swH && b.close < swH, sweepLo = swL != null && i - swLb <= p.swmax && b.low < swL && b.close > swL;
    aggs.forEach((a, ti) => { if (!a) return; const k = a.idx[i]; if (k < 1 || k === a.idx[i - 1]) return; event(ti, k, i, false); });
    // touches
    let bRank = 0, bTf = -1, bLvl = null, bT1 = 0, bCnt = 0, bFlip = false, sRank = 0, sTf = -1, sLvl = null, sT1 = 0, sCnt = 0, sFlip = false, badB = -1, badS = -1;
    const bodyTop = Math.max(b.open, b.close), bodyBot = Math.min(b.open, b.close);
    for (let q = snr.length - 1; q >= 0; q--) {
      const L = snr[q];
      const body = L.isRes ? bodyTop >= L.price : bodyBot <= L.price, wick = !body && (L.isRes ? b.high >= L.price - tol : b.low <= L.price + tol);
      if (!wick) continue;
      const ok = (L.fresh || !p.fresh) && (L.missed || !p.miss) && (p.flipT || !L.flipped) && TFS[L.tfi].secs >= minLvlSecs;
      if (ok && L.isRes) { sCnt++; if (5 - L.tfi > sRank) { sRank = 5 - L.tfi; sTf = L.tfi; sLvl = L.price; sT1 = L.t1; sFlip = L.flipped; } }
      else if (ok) { bCnt++; if (5 - L.tfi > bRank) { bRank = 5 - L.tfi; bTf = L.tfi; bLvl = L.price; bT1 = L.t1; bFlip = L.flipped; } }
      else if (L.fresh) { if (L.isRes) badS = Math.max(badS, 5 - L.tfi); else badB = Math.max(badB, 5 - L.tfi); }
      if (p.histall && L.fresh) out.segments.push({ t1: L.t1, t2: b.time, price: L.price, color: TFS[L.tfi].col, width: 1, style: ok ? 0 : 2, opacity: ok ? 1 : 0.45 });
      if (L.fresh) { L.fresh = false; if (!p.flip) snr.splice(q, 1); }
    }
    const buyTouch = bCnt > 0 && (sweepLo || !p.sweep), sellTouch = sCnt > 0 && (sweepHi || !p.sweep);
    if (buyTouch && (p.histall || !touchMode)) mark(true, i, bTf, bLvl, bT1, sweepLo, !p.histall);
    if (sellTouch && (p.histall || !touchMode)) mark(false, i, sTf, sLvl, sT1, sweepHi, !p.histall);
    if (p.bad && !buyTouch && badB >= 0) texts.push({ time: b.time, price: b.low, text: "no miss", color: "#9598a1", pos: "below", fs: 8 });
    if (p.bad && !sellTouch && badS >= 0) texts.push({ time: b.time, price: b.high, text: "no miss", color: "#9598a1", pos: "above", fs: 8 });
    const bodyAbs = Math.abs(b.close - b.open), prev = bars[i - 1];
    const bullEng = b.close > b.open && prev.close < prev.open && b.close >= prev.open && b.open <= prev.close, bearEng = b.close < b.open && prev.close > prev.open && b.close <= prev.open && b.open >= prev.close;
    const wickB = Math.min(b.open, b.close) - b.low >= Math.max(bodyAbs, A * 0.1) * 1.5, wickS = b.high - Math.max(b.open, b.close) >= Math.max(bodyAbs, A * 0.1) * 1.5;
    const loN = Math.min(...bars.slice(Math.max(0, i - p.boLook), i).map((x) => x.low)), hiN = Math.max(...bars.slice(Math.max(0, i - p.boLook), i).map((x) => x.high));
    const tagOf = (tfi, flip, sw, cnt) => `${TFS[tfi].n}${flip ? " FLIP" : " SnR"}${sw ? " + LS" : ""}${cnt >= 2 ? " ×" + cnt : ""}`;
    let goLong = false, goShort = false, ext = null, elvl = null, tag = "", sc = 0, touchInfo = null;
    if (buyTouch) {
      if (touchMode || (mode === 2 && bullEng)) { goLong = !p.rejC || b.close > b.open; ext = b.low; elvl = touchMode ? bLvl : b.close; tag = tagOf(bTf, bFlip, sweepLo, bCnt) + (mode === 2 ? " + ENG" : ""); sc = score(bTf, sweepLo, bCnt, biasUp(i), wickB, bullEng); pb = { st: 0 }; touchInfo = { buy: true, tfi: bTf, lvl: bLvl, t1: bT1, sw: sweepLo }; }
      else pb = { st: 1, lvl: bLvl, ext: b.low, bl: hiN, bar: i, tag: tagOf(bTf, bFlip, sweepLo, bCnt), sc: score(bTf, sweepLo, bCnt, biasUp(i), wickB, bullEng), tfi: bTf, t1: bT1 };
    } else if (pb.st === 1) {
      pb.ext = Math.min(pb.ext, b.low);
      if (b.close < pb.lvl || i - pb.bar > p.cbars) pb = { st: 0 };
      else if (mode === 2 && bullEng) { goLong = true; ext = pb.ext; elvl = b.close; tag = pb.tag + " + ENG"; sc = pb.sc + 1; pb = { st: 0 }; }
      else if (mode === 0 && b.close > pb.bl) { pb.st = 2; pb.bob = i; }
    } else if (pb.st === 2) {
      if (b.low < pb.ext || i - pb.bob > p.rbars) pb = { st: 0 };
      else if (b.low <= pb.bl) { goLong = true; ext = pb.ext; elvl = pb.bl; tag = pb.tag + " + BO"; sc = pb.sc + 1; pb = { st: 0 }; }
    }
    if (sellTouch) {
      if (touchMode || (mode === 2 && bearEng)) { goShort = !p.rejC || b.close < b.open; ext = b.high; elvl = touchMode ? sLvl : b.close; tag = tagOf(sTf, sFlip, sweepHi, sCnt) + (mode === 2 ? " + ENG" : ""); sc = score(sTf, sweepHi, sCnt, biasDn(i), wickS, bearEng); ps = { st: 0 }; touchInfo = { buy: false, tfi: sTf, lvl: sLvl, t1: sT1, sw: sweepHi }; }
      else ps = { st: 1, lvl: sLvl, ext: b.high, bl: loN, bar: i, tag: tagOf(sTf, sFlip, sweepHi, sCnt), sc: score(sTf, sweepHi, sCnt, biasDn(i), wickS, bearEng), tfi: sTf, t1: sT1 };
    } else if (ps.st === 1) {
      ps.ext = Math.max(ps.ext, b.high);
      if (b.close > ps.lvl || i - ps.bar > p.cbars) ps = { st: 0 };
      else if (mode === 2 && bearEng) { goShort = true; ext = ps.ext; elvl = b.close; tag = ps.tag + " + ENG"; sc = ps.sc + 1; ps = { st: 0 }; }
      else if (mode === 0 && b.close < ps.bl) { ps.st = 2; ps.bob = i; }
    } else if (ps.st === 2) {
      if (b.high > ps.ext || i - ps.bob > p.rbars) ps = { st: 0 };
      else if (b.high >= ps.bl) { goShort = true; ext = ps.ext; elvl = ps.bl; tag = ps.tag + " + BO"; sc = ps.sc + 1; ps = { st: 0 }; }
    }
    if (buyTouch) dbg.touchB++; if (sellTouch) dbg.touchS++; if (goLong) dbg.goL++; if (goShort) dbg.goS++;
    if (goLong && goShort) { goLong = false; goShort = false; }
    if (useBias) { const bl = goLong || goShort; goLong = goLong && biasUp(i); goShort = goShort && biasDn(i); if (bl && !goLong && !goShort) dbg.biasBlock++; }
    const g = grade(sc); if (grank(g) < grank(minGrade)) { goLong = false; goShort = false; }
    // manage the open trade
    if (trade && i > trade.bar) {
      const hitSL = trade.dir === 1 ? b.low <= trade.sl : b.high >= trade.sl, hitTP = trade.dir === 1 ? b.high >= trade.tp : b.low <= trade.tp;
      if (!hitSL && (trade.dir === 1 ? b.high >= trade.tp1 : b.low <= trade.tp1)) trade.hit1 = true;
      if (hitSL || hitTP || i - trade.bar >= p.maxBars) { trade.endI = i; trade.res = hitSL ? (trade.hit1 ? "TP1 ✓ then SL" : "SL  -1R") : hitTP ? `TP2 ✓ +${trade.rr.toFixed(1)}R` : "closed"; trade.win = !hitSL || trade.hit1; done.push(trade); trade = null; lastEnd = i; }
    }
    // open a new trade
    if (p.trades && !trade && i - lastEnd >= p.cool && (goLong || goShort) && elvl != null) {
      const dir = goLong ? 1 : -1, e = touchMode ? (goLong ? Math.max(elvl, b.low) : Math.min(elvl, b.high)) : elvl;
      const rk = Math.max(Math.abs(e - (dir === 1 ? ext - A * p.buf : ext + A * p.buf)), A * p.minRisk), sl = e - dir * rk;
      if (rk > 0 && rk <= A * p.maxRisk) {
        let tp = e + dir * rk * p.rr;
        if (p.tgt === 0) { let best = null; for (const L of snr) if (L.isRes === (dir === 1)) { const d = dir === 1 ? L.price - e : e - L.price; if (d >= rk * p.minRR && d <= rk * p.maxRR && (best == null || d < Math.abs(best - e))) best = L.price; } if (best != null) tp = best; }
        const rr = Math.abs(tp - e) / rk, tp1 = e + dir * rk * Math.min(p.tp1, rr);
        trade = { dir, bar: i, entry: e, sl, tp, tp1, rr, grade: g, tag, endI: null, hit1: false };
        if (touchMode && !p.histall && touchInfo) mark(touchInfo.buy, i, touchInfo.tfi, touchInfo.lvl, touchInfo.t1, touchInfo.sw, true);
      }
    }
  }
  // trades → position boxes, drawn like the Pine script (soft fills, text-only price labels at the right end)
  for (const tr of [...done, ...(trade ? [trade] : [])].slice(-p.keep)) {
    const t1 = bars[tr.bar].time, endIdx = tr.endI != null ? Math.max(tr.endI, tr.bar + p.minW) : null, t2 = endIdx == null ? null : bars[Math.min(endIdx, n - 1)].time;
    out.zones.push({ t1, t2, top: Math.max(tr.entry, tr.tp), bottom: Math.min(tr.entry, tr.tp), color: "#26A69A", label: "", fill: 0.25, stroke: 0 });
    out.zones.push({ t1, t2, top: Math.max(tr.entry, tr.sl), bottom: Math.min(tr.entry, tr.sl), color: "#EF5350", label: "", fill: 0.25, stroke: 0 });
    texts.push({ time: t1, price: tr.entry, text: `${tr.dir === 1 ? "BUY" : "SELL"}  ${tr.grade}  ·  1:${tr.rr.toFixed(1)}RR\n${tr.tag}`, color: "#065F46", align: "start", pos: tr.dir === 1 ? "above" : "below", fs: 10 });
    out.segments.push({ t1, t2, price: tr.tp1, color: "#065F46", style: 2, opacity: 0.8, text: `TP1  ${fmt(tr.tp1)}  (${Math.min(p.tp1, tr.rr).toFixed(2).replace(/\.?0+$/, "")}R)`, tcol: "#059669" }, { t1, t2, price: tr.tp, color: "#26A69A", width: 1, opacity: 0.001, text: `TP2  ${fmt(tr.tp)}  (${tr.rr.toFixed(1)}R)`, tcol: "#059669" },
      { t1, t2, price: tr.entry, color: "#2563eb", width: 1, opacity: 0.001, text: `Entry  ${fmt(tr.entry)}`, tcol: "#2563EB" }, { t1, t2, price: tr.sl, color: "#dc2626", width: 1, opacity: 0.001, text: `SL  ${fmt(tr.sl)}`, tcol: "#DC2626" });
    if (tr.res && p.showRes) texts.push({ time: bars[tr.endI].time, price: tr.win ? tr.tp : tr.sl, text: tr.res, color: tr.win ? "#059669" : "#DC2626", pos: "above", fs: 10 });
  }
  // live levels
  const KIND = (s) => (s.flipped ? (s.isRes ? "SBR" : "RBS") : s.gap ? "GAP" : s.isRes ? "RES" : "SUP");
  for (const L of snr) out.segments.push({ t1: L.t1, t2: null, price: L.price, color: TFS[L.tfi].col, style: L.gap ? 3 : L.fresh ? 0 : 2, width: L.tfi <= 1 ? 2 : 1, opacity: L.fresh ? 1 : 0.55, text: p.lbl ? `${TFS[L.tfi].n} ${KIND(L)}${L.fresh ? "" : " ·used"}` : "" });
  const none = aggs.every((a) => !a);
  out.debug = dbg;
  out.note = none ? "No SnR timeframe is at or above the chart timeframe — switch a timeframe on or move to a lower chart." : `${snr.length} live levels`;
  return out;
}

// ═════════════════════════════════════════════════════════════════════
// 3. ICT/SMC INSTITUTIONAL SYSTEM v6.6 · GOLD — core port
// ═════════════════════════════════════════════════════════════════════
export function ictSmc(bars, p) {
  const out = EMPTY(), n = bars.length, tf = chartSecs(bars), gold = p.gold === 1;
  const atr = atrArr(bars), atr50 = atrArr(bars, 50), c = closes(bars), eF = emaArr(c, p.emaF), eS = emaArr(c, p.emaS), eT = emaArr(c, p.emaT), eB = emaArr(c, p.emaB);
  const H = (i) => bars[i].high, L = (i) => bars[i].low, C = (i) => bars[i].close, O = (i) => bars[i].open, body = (i) => Math.abs(C(i) - O(i)), rng = (i) => H(i) - L(i) + 1e-10;
  const A = (i) => atr[i] ?? H(i) - L(i);
  // HTF context (built from loaded candles)
  const bD = htfBias(bars, DAY), b4 = htfBias(bars, 14400), b1 = htfBias(bars, 3600);
  const a4 = aggregate(bars, 14400), aD = aggregate(bars, DAY);
  const hl20 = (a) => (i) => { const k = a.idx[i] - 1; if (k < 0) return null; const s = a.buckets.slice(Math.max(0, k - 19), k + 1); return { h: Math.max(...s.map((x) => x.h)), l: Math.min(...s.map((x) => x.l)) }; };
  const h4 = hl20(a4), hD = hl20(aD);
  const vw = vwapArr(bars, (t) => Math.floor(t / DAY));
  const ph10 = pivots(bars.map((b) => b.high), 10, true), pl10 = pivots(bars.map((b) => b.low), 10, false), ph5 = pivots(bars.map((b) => b.high), 5, true), pl5 = pivots(bars.map((b) => b.low), 5, false);
  const step = p.psy, ivPH = pivots(bars.map((b) => b.high), p.iobLen, true), ivPL = pivots(bars.map((b) => b.low), p.iobLen, false);
  let iobHv = null, iobHb = true, iobLv = null, iobLb = true;
  const capOb = p.obMax * 2 + (p.iob ? p.iobMax : 0);
  const trim = (arr, bull, cap, i) => { const live = arr.filter((x) => x.bull === bull && x.end == null); for (let q = 0; q < live.length - cap; q++) live[q].end = i; };
  const grade = (s) => (s >= 8 ? "A" : s >= 6 ? "B" : s >= 5 ? "C" : "D");
  const psyNear = (px, tol) => Math.abs(px - Math.round(px / step) * step) <= tol;
  const last = { ssl: -1e9, bsl: -1e9, bullBrk: -1e9, bearBrk: -1e9, bullImb: -1e9, bearImb: -1e9 };

  let swPH = null, swPHi = 0, swPL = null, swPLi = 0, swTrend = true, inPH = null, inPHi = 0, inPL = null, inPLi = 0, inTrend = true;
  const obs = [], fvgs = [], ifvgs = [], bosSegs = [];
  let bullSeq = 0, bullSweepBar = 0, bullMssBar = 0, bullZoneBar = 0, bullSwept = null, bearSeq = 0, bearSweepBar = 0, bearMssBar = 0, bearZoneBar = 0, bearSwept = null, bullSrc = "", bearSrc = "";
  const sigs = [];
  const texts = (out.texts = []);
  const hhP = pivots(bars.map((b) => b.high), p.hhLen, true), hhL = pivots(bars.map((b) => b.low), p.hhLen, false), lqP = pivots(bars.map((b) => b.high), 3, true), lqL = pivots(bars.map((b) => b.low), 3, false);
  let lstPH = null, lstPL = null, trailTop = null, trailTopT = null, trailBot = null, trailBotT = null, dashScores = [0, 0], upCntLast = 0;
  const lqHi = [], lqLo = [], lqDone = [], turns = [], pj = { sh: null, sl: null, bh: null, bl: null, bias: 0, step: 1 };
  const dbg = { ssl: 0, bsl: 0, mss: 0, st2: 0, st3: 0, retest: 0, confirm: 0, gradeFail: 0 };

  const parts = (i, bull, h, l, dispAtr, isFvg, htfUp, hc) => {
    const d = dispAtr >= 2 ? 2 : dispAtr >= 1.2 ? 1 : 0, sz = (h - l) / (A(i) + 1e-10);
    const p2 = isFvg ? (sz >= 1 ? 2 : sz >= 0.5 ? 1 : 0) : (i - (bull ? last.bullImb : last.bearImb) <= 3 ? 2 : 0);
    const sw = i - (bull ? last.ssl : last.bsl) <= p.sweepLb ? 2 : 0, ht = bull === htfUp ? 1 : 0;
    const pn = Math.round(((h + l) / 2) / step) * step, ps = pn >= l - A(i) * 0.25 && pn <= h + A(i) * 0.25 ? 1 : 0;
    return { d, p2, sw, ht, ps, hc, sum: d + p2 + sw + ht + ps + hc };
  };

  for (let i = 12; i < n; i++) {
    const a = A(i), a1 = atr[i - 1] ?? a, time = bars[i].time;
    // ── structure
    if (ph10[i] != null) { swPH = ph10[i]; swPHi = i - 10; } if (pl10[i] != null) { swPL = pl10[i]; swPLi = i - 10; }
    const swBullBos = swPH != null && C(i - 1) > swPH && C(i - 2) <= swPH, swBearBos = swPL != null && C(i - 1) < swPL && C(i - 2) >= swPL;
    const swBullChoch = swBullBos && !swTrend, swBearChoch = swBearBos && swTrend;
    if (swBullBos) { swTrend = true; if (p.showMs) out.segments.push({ t1: bars[swPHi].time, t2: bars[i - 1].time, price: swPH, color: swBullChoch ? "#A855F7" : "#22C55E", width: swBullChoch ? 2 : 1, text: swBullChoch ? "CHoCH ▲" : "BOS ▲" }); }
    if (swBearBos) { swTrend = false; if (p.showMs) out.segments.push({ t1: bars[swPLi].time, t2: bars[i - 1].time, price: swPL, color: swBearChoch ? "#EC4899" : "#EF4444", width: swBearChoch ? 2 : 1, text: swBearChoch ? "CHoCH ▼" : "BOS ▼" }); }
    if (ph5[i] != null) { inPH = ph5[i]; inPHi = i - 5; } if (pl5[i] != null) { inPL = pl5[i]; inPLi = i - 5; }
    const ibBull = inPH != null && C(i - 1) > inPH && C(i - 2) <= inPH && (swPH == null || Math.abs(inPH - swPH) > a * 0.1), ibBear = inPL != null && C(i - 1) < inPL && C(i - 2) >= inPL && (swPL == null || Math.abs(inPL - swPL) > a * 0.1);
    const inBullChoch = ibBull && !inTrend, inBearChoch = ibBear && inTrend;
    if (ibBull) inTrend = true; if (ibBear) inTrend = false;
    const mssBull = C(i - 1) > O(i - 1) && body(i - 1) > a && body(i - 1) / rng(i - 1) > 0.45 && inPH != null && C(i - 1) > inPH && !inTrend;
    const mssBear = C(i - 1) < O(i - 1) && body(i - 1) > a && body(i - 1) / rng(i - 1) > 0.45 && inPL != null && C(i - 1) < inPL && inTrend;
    let iBrkBull = false, iBrkBear = false;
    if (ivPH[i] != null) { iobHv = ivPH[i]; iobHb = false; } if (ivPL[i] != null) { iobLv = ivPL[i]; iobLb = false; }
    if (!iobHb && iobHv != null && C(i) > iobHv) { iBrkBull = true; iobHb = true; } if (!iobLb && iobLv != null && C(i) < iobLv) { iBrkBear = true; iobLb = true; }
    // key-level context
    const lo20 = Math.min(...bars.slice(i - 20, i).map((x) => x.low)), hi20 = Math.max(...bars.slice(i - 20, i).map((x) => x.high));
    if (L(i) < lo20 && C(i) > lo20) last.ssl = i; if (H(i) > hi20 && C(i) < hi20) last.bsl = i;
    if (swBullBos || ibBull || mssBull) last.bullBrk = i; if (swBearBos || ibBear || mssBear) last.bearBrk = i;
    if (L(i) > H(i - 2)) last.bullImb = i; if (H(i) < L(i - 2)) last.bearImb = i;
    const htfUp = b4(i) === 1, x4 = h4(i), xD = hD(i);
    const conf = (lvl) => [x4?.h, x4?.l, xD?.h, xD?.l].some((v) => v != null && Math.abs(lvl - v) < a * 0.5);
    // total = displacement + imbalance + structure-break points + sweep + HTF + round number + HTF level (same 0-11 sum as the Pine f_key_score)
    const score = (bull, h, l, disp, brk, isFvg) => parts(i, bull, h, l, disp, isFvg, htfUp, conf(h) || conf(l) ? 1 : 0).sum + brk;
    const pass = (s) => !p.kl || s >= p.klMin;

    // ── order blocks
    const addOb = (bull, swing) => {
      for (let k = 1; k <= p.obLook; k++) {
        const j = i - k; if (j < 0) break;
        if (bull ? !(C(j) < O(j)) : !(C(j) > O(j))) continue;
        const oh = p.obRange === 1 ? H(j) : Math.max(O(j), C(j)), ol = p.obRange === 1 ? L(j) : Math.min(O(j), C(j));
        if (!(body(j) >= (swing ? a * p.obMinBody : a * p.iobMin))) continue;
        const sc = score(bull, oh, ol, Math.max(body(i), body(i - 1)) / (a + 1e-10), swing ? 2 : 1, false);
        if (!pass(sc)) break;
        obs.push({ bull, swing, h: oh, l: ol, t1: bars[j].time, bar: i, sc, end: null }); trim(obs, bull, capOb, i); break;
      }
    };
    if (swBullBos || mssBull) addOb(true, true); if (swBearBos || mssBear) addOb(false, true);
    if (p.iob) { if (iBrkBull) addOb(true, false); if (iBrkBear) addOb(false, false); }
    for (const o of obs) { if (o.end != null) continue; const mid = (o.h + o.l) / 2; if (o.bull ? C(i) < o.l || (p.obMitig === 1 && C(i) < mid) : C(i) > o.h || (p.obMitig === 1 && C(i) > mid)) o.end = i; }

    // ── FVGs (gap between bar i-3 and bar i-1, displacement candle i-2)
    const bullSz = L(i - 1) - H(i - 3), bearSz = L(i - 3) - H(i - 1);
    const sizeOk = (sz) => (gold ? sz >= a * p.fvgAtr : sz > a * 0.1 && (sz / C(i)) * 100 >= p.fvgPct);
    const midDisp = body(i - 2) > a && body(i - 2) / rng(i - 2) > 0.5, disp2 = body(i - 2) / (a + 1e-10);
    let newBullFvg = null, newBearFvg = null;
    if (sizeOk(bullSz) && C(i - 2) > O(i - 2)) { const sc = score(true, L(i - 1), H(i - 3), disp2, i - last.bullBrk <= 3 ? 2 : 0, true); if (pass(sc)) newBullFvg = { bull: true, h: L(i - 1), l: H(i - 3), t1: bars[i - 2].time, bar: i, sc, strong: bullSz > a * 0.5 && midDisp, end: null }; }
    if (sizeOk(bearSz) && C(i - 2) < O(i - 2)) { const sc = score(false, L(i - 3), H(i - 1), disp2, i - last.bearBrk <= 3 ? 2 : 0, true); if (pass(sc)) newBearFvg = { bull: false, h: L(i - 3), l: H(i - 1), t1: bars[i - 2].time, bar: i, sc, strong: bearSz > a * 0.5 && midDisp, end: null }; }
    if (p.fvg) { if (newBullFvg) { fvgs.push(newBullFvg); trim(fvgs, true, p.fvgMax, i); } if (newBearFvg) { fvgs.push(newBearFvg); trim(fvgs, false, p.fvgMax, i); } }
    let inBullFvgValid = false, inBearFvgValid = false, bullFvgStr = false, bearFvgStr = false, inBullIfvg = false, inBearIfvg = false;
    for (const f of fvgs) {
      if (f.end != null) continue;
      const ce = (f.h + f.l) / 2;
      if (C(i) >= f.l && C(i) <= f.h) { if (f.bull) { if (C(i) >= ce) inBullFvgValid = true; if (f.strong) bullFvgStr = true; } else { if (C(i) <= ce) inBearFvgValid = true; if (f.strong) bearFvgStr = true; } }
      if (f.bull ? C(i) < f.l : C(i) > f.h) {
        f.end = i;
        if (p.ifvg && (!p.kl || body(i) / (a + 1e-10) >= p.ifvgDisp)) ifvgs.push({ bull: !f.bull, h: f.h, l: f.l, t1: time, sc: f.sc, end: null });
      }
    }
    for (const f of ifvgs) { if (f.end != null) continue; if (C(i) >= f.l && C(i) <= f.h) { if (f.bull) inBullIfvg = true; else inBearIfvg = true; } if (f.bull ? C(i) < f.l : C(i) > f.h) f.end = i; }
    // OB containment (swing OBs only)
    let bestBullObL = null, bestBearObH = null, bullObStr = false, bearObStr = false;
    for (const o of obs) { if (o.end != null || !o.swing || C(i) < o.l || C(i) > o.h) continue; if (o.bull) { if (bestBullObL == null || o.l > bestBullObL) bestBullObL = o.l; } else if (bestBearObH == null || o.h < bestBearObH) bestBearObH = o.h; }
    const inBullOb = bestBullObL != null, inBearOb = bestBearObH != null;

    // ── signal engine
    // ── HH/HL/LH/LL labels
    if (hhP[i] != null) { const tag = lstPH == null ? "H" : hhP[i] > lstPH ? "HH" : "LH"; if (p.showHhll) texts.push({ time: bars[i - p.hhLen].time, price: hhP[i], text: tag, color: tag === "HH" ? "#22C55E" : "#EF4444", pos: "above" }); lstPH = hhP[i]; }
    if (hhL[i] != null) { const tag = lstPL == null ? "L" : hhL[i] > lstPL ? "HL" : "LL"; if (p.showHhll) texts.push({ time: bars[i - p.hhLen].time, price: hhL[i], text: tag, color: tag === "HL" ? "#22C55E" : "#EF4444", pos: "below" }); lstPL = hhL[i]; }
    // ── liquidity lines at minor highs/lows
    if (p.showLiq) {
      if (lqP[i] != null) { lqHi.push({ v: lqP[i], t1: bars[i - 3].time }); if (lqHi.length > p.liqMax) lqHi.shift(); }
      if (lqL[i] != null) { lqLo.push({ v: lqL[i], t1: bars[i - 3].time }); if (lqLo.length > p.liqMax) lqLo.shift(); }
      for (let k = lqHi.length - 1; k >= 0; k--) if (H(i) > lqHi[k].v) { lqDone.push({ ...lqHi[k], t2: time, hi: true }); texts.push({ time, price: lqHi[k].v, text: "$", color: "#EF4444", pos: "above" }); lqHi.splice(k, 1); }
      for (let k = lqLo.length - 1; k >= 0; k--) if (L(i) < lqLo[k].v) { lqDone.push({ ...lqLo[k], t2: time, hi: false }); texts.push({ time, price: lqLo[k].v, text: "$", color: "#22C55E", pos: "below" }); lqLo.splice(k, 1); }
    }
    // ── strong / weak high & low trail
    if (trailTop == null || H(i) > trailTop) { trailTop = H(i); trailTopT = time; } if (trailBot == null || L(i) < trailBot) { trailBot = L(i); trailBotT = time; }
    if (swBullBos && !swBullChoch) { trailBot = L(i); trailBotT = time; } if (swBearBos && !swBearChoch) { trailTop = H(i); trailTopT = time; }
    // ── HTF agreement count and EMA x VWAP swing-turn signals
    const upc = (b4(i) > 0 ? 1 : 0) + (bD(i) > 0 ? 1 : 0) + (b1(i) > 0 ? 1 : 0); upCntLast = upc;
    if (p.turn && i > p.turnLb * 3 && eF[i - 1] != null && eS[i - 1] != null && eF[i] != null && eS[i] != null) {
      const w = p.turnLb * 3; let lo = Infinity, loI = i, hi = -Infinity, hiI = i;
      for (let j = i - w + 1; j <= i; j++) { if (L(j) <= lo) { lo = L(j); loI = j; } if (H(j) >= hi) { hi = H(j); hiI = j; } }
      const up2 = eF[i - 1] <= eS[i - 1] && eF[i] > eS[i], dn2 = eF[i - 1] >= eS[i - 1] && eF[i] < eS[i], vwOn = p.useVwap && num(vw[i]);
      const bufT = a * (gold ? p.slBuf : 0.3), minT = a * (gold ? p.minRisk : 0.1);
      if (up2 && loI - i >= -p.turnLb && loI - i <= -1 && (!vwOn || C(i) > vw[i])) { const rsk = Math.max(C(i) - (lo - bufT), minT), withH = upc >= 2; turns.push({ dir: 1, i, entry: C(i), sl: C(i) - rsk, risk: rsk, finalR: withH ? p.tpAligned : p.tpCounter, withHtf: withH }); }
      if (dn2 && hiI - i >= -p.turnLb && hiI - i <= -1 && (!vwOn || C(i) < vw[i])) { const rsk = Math.max(hi + bufT - C(i), minT), withH = upc <= 1; turns.push({ dir: -1, i, entry: C(i), sl: C(i) + rsk, risk: rsk, finalR: withH ? p.tpAligned : p.tpCounter, withHtf: withH }); }
    }
    // ── projected path state (locked until a zone is invalidated)
    {
      const rngHi = Math.max(...bars.slice(Math.max(0, i - 49), i + 1).map((x) => x.high)), rngLo = Math.min(...bars.slice(Math.max(0, i - 49), i + 1).map((x) => x.low));
      const bearInv = pj.sh != null && C(i) > pj.sh, bullInv = pj.bl != null && C(i) < pj.bl;
      const dirBull = p.projBias === 1 || (p.projBias === 0 && pj.bias === 1), eqLock = pj.sh != null && pj.bl != null ? (pj.sh + pj.bl) / 2 : null;
      if (pj.sh != null && pj.bh != null) {
        if (pj.step === 1 && (dirBull ? L(i) <= pj.bh : H(i) >= pj.sl)) pj.step = 2;
        else if (pj.step === 2 && (dirBull ? H(i) >= pj.sl : L(i) <= pj.bh)) pj.step = 3;
        else if (pj.step === 3 && (dirBull ? L(i) <= eqLock : H(i) >= eqLock)) pj.step = 4;
      }
      if (p.proj && (pj.sh == null || pj.bh == null || bearInv || bullInv || pj.step >= 4)) {
        let sh = null, sl2 = null, bh = null, bl2 = null;
        for (const z of [...obs, ...fvgs]) { if (z.end != null) continue; if (!z.bull && z.l > C(i) && (sl2 == null || z.l < sl2)) { sl2 = z.l; sh = z.h; } if (z.bull && z.h < C(i) && (bh == null || z.h > bh)) { bh = z.h; bl2 = z.l; } }
        if (sl2 == null) { sh = Math.max(rngHi, C(i) + a); sl2 = sh - a * 0.6; }
        if (bh == null) { bl2 = Math.min(rngLo, C(i) - a); bh = bl2 + a * 0.6; }
        const bs = (swTrend ? 1 : -1) + (upc >= 2 ? 1 : -1) + (eF[i] > eS[i] ? 1 : -1);
        pj.sh = sh; pj.sl = sl2; pj.bh = bh; pj.bl = bl2; pj.bias = bs > 0 ? 1 : -1; pj.step = 1;
      }
    }
    if (!p.signals) continue;
    const lb = Math.max(Math.min(Math.round(p.sweepBase * Math.max(Math.min((atr50[i] ?? a) / (a + 1e-10), 2), 0.5)), 40), 5);
    // NOTE: the Pine script takes highest/lowest(lb)[1], a window that still contains the candle being tested, so its
    // sweep test can never be true. Here the window ends one candle earlier so the sweep can fire as intended.
    const rh = Math.max(...bars.slice(Math.max(0, i - 1 - lb), i - 1).map((x) => x.high)), rl = Math.min(...bars.slice(Math.max(0, i - 1 - lb), i - 1).map((x) => x.low));
    const bw = rl - L(i - 1), sw2 = H(i - 1) - rh;
    const sslSweep = L(i - 1) < rl && C(i - 1) > rl && C(i - 1) > O(i - 1) && bw >= body(i - 1) * 0.3 && (!gold || bw >= a1 * 0.1);
    const bslSweep = H(i - 1) > rh && C(i - 1) < rh && C(i - 1) < O(i - 1) && sw2 >= body(i - 1) * 0.3 && (!gold || sw2 >= a1 * 0.1);
    if (bslSweep && bullSeq > 0) bullSeq = 0; if (sslSweep && bearSeq > 0) bearSeq = 0;
    if (sslSweep) dbg.ssl++; if (bslSweep) dbg.bsl++; if (mssBull || mssBear) dbg.mss++;
    if (sslSweep && bullSeq === 0) { bullSeq = 1; bullSweepBar = i - 1; bullSwept = rl; }
    if (bslSweep && bearSeq === 0) { bearSeq = 1; bearSweepBar = i - 1; bearSwept = rh; }
    if (bullSeq === 1) { if (i - bullSweepBar > p.mssMax) bullSeq = 0; else if (mssBull || swBullChoch || inBullChoch) { bullSeq = 2; bullMssBar = i; } }
    if (bearSeq === 1) { if (i - bearSweepBar > p.mssMax) bearSeq = 0; else if (mssBear || swBearChoch || inBearChoch) { bearSeq = 2; bearMssBar = i; } }
    if (bullSeq === 2) { if (i - bullMssBar > p.zoneMax) bullSeq = 0; else if (newBullFvg && p.fvg) { bullSeq = 3; bullZoneBar = i; bullSrc = "FVG"; } else if (inBullIfvg) { bullSeq = 3; bullZoneBar = i; bullSrc = "IFVG"; } else if (inBullOb) { bullSeq = 3; bullZoneBar = i; bullSrc = "OB"; } }
    if (bearSeq === 2) { if (i - bearMssBar > p.zoneMax) bearSeq = 0; else if (newBearFvg && p.fvg) { bearSeq = 3; bearZoneBar = i; bearSrc = "FVG"; } else if (inBearIfvg) { bearSeq = 3; bearZoneBar = i; bearSrc = "IFVG"; } else if (inBearOb) { bearSeq = 3; bearZoneBar = i; bearSrc = "OB"; } }
    const bullRetest = bullSeq === 3 && i - bullZoneBar <= p.retestMax && (inBullFvgValid || inBullOb || inBullIfvg), bearRetest = bearSeq === 3 && i - bearZoneBar <= p.retestMax && (inBearFvgValid || inBearOb || inBearIfvg);
    if (bullSeq === 3 && i - bullZoneBar > p.retestMax) bullSeq = 0; if (bearSeq === 3 && i - bearZoneBar > p.retestMax) bearSeq = 0;
    if (bullSeq === 2 || bearSeq === 2) dbg.st2++; if (bullSeq === 3 || bearSeq === 3) dbg.st3++; if (bullRetest || bearRetest) dbg.retest++;
    const zoneMid = (bull) => { const f = fvgs.filter((x) => x.end == null && x.bull === bull && C(i) >= x.l && C(i) <= x.h).pop(); return f ? (f.h + f.l) / 2 : bull ? (bestBullObL != null ? bestBullObL + a / 2 : null) : bestBearObH != null ? bestBearObH - a / 2 : null; };
    const lowW = Math.min(O(i), C(i)) - L(i), upW = H(i) - Math.max(O(i), C(i));
    const bullEng = C(i) > O(i) && O(i) <= C(i - 1) && C(i) > O(i - 1) && body(i) > body(i - 1) * 0.8, bearEng = C(i) < O(i) && O(i) >= C(i - 1) && C(i) < O(i - 1) && body(i) > body(i - 1) * 0.8;
    const zm1 = zoneMid(true), zm2 = zoneMid(false);
    const bullConfirm = bullRetest && (bullEng || (C(i) > O(i) && lowW >= body(i) * 0.2)) && (zm1 == null || C(i) >= zm1), bearConfirm = bearRetest && (bearEng || (C(i) < O(i) && upW >= body(i) * 0.2)) && (zm2 == null || C(i) <= zm2);
    if (bullConfirm || bearConfirm) dbg.confirm++;
    const up = (b4(i) === 1 ? 1 : 0) + (bD(i) === 1 ? 1 : 0) + (b1(i) === 1 ? 1 : 0), dn = (b4(i) === -1 ? 1 : 0) + (bD(i) === -1 ? 1 : 0) + (b1(i) === -1 ? 1 : 0);
    const vwOk = !!p.useVwap && num(vw[i]), emaBull = eF[i] > eS[i], emaBear = eF[i] < eS[i];
    const sBull = () => (up === 3 ? 4 : up >= 2 ? 2 : up >= 1 ? 1 : 0) + (sslSweep ? 2 + (bw > a * 0.3 ? 1 : 0) : 0) + (mssBull ? 3 : swBullChoch || inBullChoch ? 2 : swBullBos ? 1 : 0) + (inBullFvgValid ? 1 + (bullFvgStr ? 1 : 0) : inBullIfvg ? 1 : 0) + (inBullOb ? 1 : 0) + (swTrend ? 2 : 0) + (emaBull ? 1 : 0) + (vwOk && C(i) > vw[i] ? 1 : 0) + (psyNear(L(i), Math.max(a * 0.35, 0.6)) ? 1 : 0);
    const sBear = () => (dn === 3 ? 4 : dn >= 2 ? 2 : dn >= 1 ? 1 : 0) + (bslSweep ? 2 + (sw2 > a * 0.3 ? 1 : 0) : 0) + (mssBear ? 3 : swBearChoch || inBearChoch ? 2 : swBearBos ? 1 : 0) + (inBearFvgValid ? 1 + (bearFvgStr ? 1 : 0) : inBearIfvg ? 1 : 0) + (inBearOb ? 1 : 0) + (!swTrend ? 2 : 0) + (emaBear ? 1 : 0) + (vwOk && C(i) < vw[i] ? 1 : 0) + (psyNear(H(i), Math.max(a * 0.35, 0.6)) ? 1 : 0);
    if (i === n - 1) dashScores = [sBull(), sBear()];
    const gradeOf = (s) => (s >= 16 ? "A+" : s >= 12 ? "A" : s >= 8 ? "B" : s >= 4 ? "C" : "–"), okG = (g) => g === "A+" || g === "A" || (p.showBC && (g === "B" || g === "C"));
    const buf = a * (gold ? p.slBuf : 0.3), minRisk = a * (gold ? p.minRisk : 0.1);
    for (const dir of [1, -1]) {
      if (!(dir === 1 ? bullConfirm : bearConfirm)) continue;
      const sc = dir === 1 ? sBull() : sBear(), g = gradeOf(sc); if (!okG(g) || sc < 4) { dbg.gradeFail++; continue; }
      const raw = dir === 1 ? (bullSwept ?? bestBullObL ?? Math.min(...bars.slice(i - 4, i + 1).map((x) => x.low))) : (bearSwept ?? bestBearObH ?? Math.max(...bars.slice(i - 4, i + 1).map((x) => x.high)));
      const rsk = Math.max(dir === 1 ? C(i) - (raw - buf) : raw + buf - C(i), minRisk), withHtf = dir === 1 ? up >= 2 : dn >= 2, finalR = withHtf ? p.tpAligned : p.tpCounter;
      if (finalR < p.minRR) continue;
      sigs.push({ dir, i, entry: C(i), sl: C(i) - dir * rsk, risk: rsk, finalR, g, sc, src: dir === 1 ? bullSrc : bearSrc, withHtf });
      out.markers.push({ time, position: dir === 1 ? "belowBar" : "aboveBar", shape: dir === 1 ? "arrowUp" : "arrowDown", color: dir === 1 ? "#22C55E" : "#EF4444", text: `${dir === 1 ? "LONG" : "SHORT"} ${g}` });
      if (dir === 1) bullSeq = 4; else bearSeq = 4;
    }
    if (sslSweep && bullSeq === 4) { bullSeq = 1; bullSweepBar = i - 1; bullSwept = rl; } if (bslSweep && bearSeq === 4) { bearSeq = 1; bearSweepBar = i - 1; bearSwept = rh; }
  }

  // ── drawing
  const act = (arr, bull, max) => arr.filter((x) => x.bull === bull && x.end == null).slice(-max);
  const zone = (z, base, label) => out.zones.push({ t1: z.t1, t2: z.end != null ? bars[z.end].time : null, top: z.h, bottom: z.l, color: base, label });
  for (const bull of [true, false]) {
    for (const o of act(obs, bull, capOb)) zone(o, o.swing ? (bull ? "#22C55E" : "#EF4444") : (bull ? "#3179F5" : "#F77C80"), `${o.swing ? "OB" : "iOB"} ${grade(o.sc)} ${o.sc}`);
    for (const f of act(fvgs, bull, p.fvgMax)) zone(f, bull ? "#10B981" : "#F43F5E", `${f.strong ? "FVG+" : "FVG"} ${grade(f.sc)} ${f.sc}`);
    for (const f of act(ifvgs, bull, p.ifvgMax)) zone(f, bull ? "#06B6D4" : "#F59E0B", `iFVG ${bull ? "▲" : "▼"}`);
  }
  out.segments.push(...bosSegs, ...out.segments.splice(0).slice(-p.msMax)); // keep the most recent structure lines
  // signal boxes
  for (const s of sigs.slice(-p.keep)) {
    if (!p.boxes) break;
    let endI = null, hit = null; const target = s.entry + s.dir * s.risk * s.finalR;
    for (let j = s.i + 1; j < Math.min(n, s.i + 150); j++) { if (s.dir === 1 ? L(j) <= s.sl : H(j) >= s.sl) { endI = j; hit = "sl"; break; } if (s.dir === 1 ? H(j) >= target : L(j) <= target) { endI = j; hit = "tp"; break; } }
    const t1 = bars[s.i].time, t2 = endI != null ? bars[endI].time : null, col = s.dir === 1 ? "#22C55E" : "#EF4444";
    out.zones.push({ t1, t2, top: Math.max(s.entry, target), bottom: Math.min(s.entry, target), color: "#089981", label: `${s.dir === 1 ? "LONG" : "SHORT"} ${s.g} · ${s.src}${s.withHtf ? " · with HTF" : " · vs HTF"}` });
    out.zones.push({ t1, t2, top: Math.max(s.entry, s.sl), bottom: Math.min(s.entry, s.sl), color: "#f23645", label: "" });
    out.segments.push({ t1, t2, price: s.entry, color: "#9aa3b2", width: 2, text: `Entry ${fmt(s.entry)}` }, { t1, t2, price: s.sl, color: "#f23645", text: `SL ${fmt(s.sl)}` });
    for (let r = 1; r <= p.tpCount; r++) { const px = s.entry + s.dir * s.risk * r; out.segments.push({ t1, t2, price: px, color: col, style: 2, opacity: r <= s.finalR ? 1 : 0.4, text: `TP${r} ${fmt(px)}` }); }
    if (hit) out.markers.push({ time: bars[endI].time, position: s.dir === 1 ? "aboveBar" : "belowBar", shape: "circle", color: hit === "tp" ? "#22C55E" : "#EF4444", text: hit === "tp" ? `✓ +${s.finalR}R` : "✗ -1R" });
  }
  // lines (same colours as the TradingView script)
  const mk = (arr) => arr.map((v, i) => ({ time: bars[i].time, value: v }));
  const useVw = !!p.useVwap;
  if (useVw && p.showVwap) out.lines.push(lineOf("vw", "#F59E0B", 2, mk(vw)));
  if (p.showEma) out.lines.push(lineOf("ef", "#38BDF8", 1, mk(eF)), lineOf("es", "#F472B6", 1, mk(eS)));
  if (p.showEmaSlow) out.lines.push(lineOf("et", "#A3A3A3", 1, mk(eT)), lineOf("eb", "#E5E7EB", 2, mk(eB)));
  const price = C(n - 1), atrL = A(n - 1);
  // PDH / PDL / PWH / PWL
  if (p.showPd && n > 2) {
    const pd = prevDayAt(bars)(n - 1), wk = bucketKey(bars[n - 1].time, WEEK), prevW = bars.filter((b) => bucketKey(b.time, WEEK) === wk - WEEK);
    const add = (v, col, w, t) => out.segments.push({ t1: null, t2: null, price: v, color: col, width: w, opacity: 0.85, text: `${t} ${fmt(v)}` });
    if (pd) { add(pd.h, "#EF4444", 1, "PDH"); add(pd.l, "#22C55E", 1, "PDL"); }
    if (prevW.length) { add(Math.max(...prevW.map((b) => b.high)), "#EF4444", 2, "PWH"); add(Math.min(...prevW.map((b) => b.low)), "#22C55E", 2, "PWL"); }
  }
  // psychological (round-number) levels — same options as the TradingView inputs
  if (p.showPsy) {
    const sl = bars.slice(-p.psyLook), lo = Math.min(...sl.map((b) => b.low)), hi = Math.max(...sl.map((b) => b.high)), px = price, first = sl[0].time;
    const base = p.psyMicroOn ? p.psyMicro : p.psy, isMul = (v, st) => Math.abs(v / st - Math.round(v / st)) < 1e-6;
    const around = p.psyMode === 1, from = around ? px - p.psyCount * p.psy : Math.min(lo, px) - p.psy, to = around ? px + p.psyCount * p.psy : Math.max(hi, px) + p.psy, items = [];
    for (let v = Math.ceil(from / base) * base, g = 0; v <= to && g < 5000; v += base, g++) {
      const kind = isMul(v, p.psyMajor) ? "maj" : isMul(v, p.psyMid) ? "mid" : isMul(v, p.psy) ? "min" : "mic";
      if ((kind === "maj" && !p.psyMajorOn) || (kind === "mid" && !p.psyMidOn) || (kind === "min" && !p.psyMinorOn) || (kind === "mic" && !p.psyMicroOn)) continue;
      items.push({ v, kind });
    }
    items.sort((x, y) => Math.abs(x.v - px) - Math.abs(y.v - px));
    for (const { v, kind } of items.slice(0, p.psyMaxLv)) {
      const st = { maj: ["#A78BFA", 0, 0.9], mid: ["#A78BFA", 2, 0.55], min: ["#60A5FA", 2, 0.5], mic: ["#94A3B8", 2, 0.3] }[kind];
      out.segments.push({ t1: null, t2: null, price: v, color: st[0], width: kind === "maj" ? 2 : 1, style: st[1], opacity: st[2], text: p.psyLbl && kind !== "mic" ? `PSY ${Math.round(v).toLocaleString("en-US")}` : "" });
      if (kind === "maj" && p.psyBand > 0) out.zones.push({ t1: first, t2: null, top: v + p.psyBand, bottom: v - p.psyBand, color: st[0], label: "", fill: 0.1 });
    }
  }
  // liquidity lines (live ones run to the right edge, taken ones stop where they were taken)
  if (p.showLiq) {
    for (const q of lqHi) out.segments.push({ t1: q.t1, t2: null, price: q.v, color: "#EF4444", opacity: 0.65, text: "" });
    for (const q of lqLo) out.segments.push({ t1: q.t1, t2: null, price: q.v, color: "#22C55E", opacity: 0.65, text: "" });
    for (const q of lqDone.slice(-p.liqKeep)) out.segments.push({ t1: q.t1, t2: q.t2, price: q.v, color: q.hi ? "#EF4444" : "#22C55E", style: 3, opacity: 0.6, text: "" });
  }
  // strong / weak high & low
  if (p.showMs && trailTop != null) {
    out.segments.push({ t1: trailTopT, t2: null, price: trailTop, color: "#EF4444", style: 3, opacity: swTrend ? 0.6 : 1, text: swTrend ? "Weak High" : "Strong High" });
    out.segments.push({ t1: trailBotT, t2: null, price: trailBot, color: "#22C55E", style: 3, opacity: swTrend ? 1 : 0.6, text: swTrend ? "Strong Low" : "Weak Low" });
  }
  // HTF key levels (H / L of the last 20 candles of each timeframe, when within 10 ATR of price)
  if (p.showHtf) {
    const defs = [[3600, "60", "#FCD34D", 2, 1], [14400, "240", "#FB923C", 0, 1], [DAY, "D", "#F87171", 0, 2]];
    for (const [secs, name, col, st, w] of defs) {
      if (secs < tf) continue;
      const a2 = aggregate(bars, secs), k = a2.idx[n - 1] - 1; if (k < 0) continue;
      const win = a2.buckets.slice(Math.max(0, k - 19), k + 1), hi = Math.max(...win.map((x) => x.h)), lo = Math.min(...win.map((x) => x.l));
      for (const [v, t] of [[hi, "H"], [lo, "L"]]) if (Math.abs(v - price) < atrL * 10) out.segments.push({ t1: bars[Math.max(0, n - 11)].time, t2: null, price: v, color: col, style: st, width: w, text: `${name} ${t}  ${fmt(v)}`, chip: 1 });
    }
  }
  // EMA turn signals
  const sigTimes = new Set(sigs.map((x) => x.i)), turnSigs = turns.filter((x) => !sigTimes.has(x.i));
  for (const tn of turnSigs.slice(-60)) texts.push({ time: bars[tn.i].time, price: tn.dir === 1 ? L(tn.i) - atrL * 0.8 : H(tn.i) + atrL * 0.8, text: tn.dir === 1 ? "EMA TURN ▲" : "EMA TURN ▼", color: "#fff", bg: tn.dir === 1 ? "#0EA5E9" : "#F97316", pos: tn.dir === 1 ? "below" : "above" });
  if (p.boxes) for (const tn of turnSigs.slice(-Math.max(1, Math.floor(p.keep / 2)))) {
    let endI = null; const target = tn.entry + tn.dir * tn.risk * tn.finalR;
    for (let j = tn.i + 1; j < Math.min(n, tn.i + 150); j++) { if (tn.dir === 1 ? L(j) <= tn.sl : H(j) >= tn.sl) { endI = j; break; } if (tn.dir === 1 ? H(j) >= target : L(j) <= target) { endI = j; break; } }
    const t1 = bars[tn.i].time, t2 = endI != null ? bars[endI].time : null;
    out.zones.push({ t1, t2, top: Math.max(tn.entry, target), bottom: Math.min(tn.entry, target), color: "#089981", label: `TURN ${tn.dir === 1 ? "BUY" : "SELL"}${tn.withHtf ? " · with HTF" : " · counter-HTF"}` }, { t1, t2, top: Math.max(tn.entry, tn.sl), bottom: Math.min(tn.entry, tn.sl), color: "#f23645", label: "" });
    out.segments.push({ t1, t2, price: tn.entry, color: "#9aa3b2", width: 2, text: `Entry ${fmt(tn.entry)}` }, { t1, t2, price: tn.sl, color: "#f23645", text: `SL ${fmt(tn.sl)}` });
  }
  // projected path (zones are locked; drawn from the live candle forward)
  if (p.proj && pj.sh != null && pj.bh != null) {
    const bull = p.projBias === 1 || (p.projBias === 0 && pj.bias === 1), bufP = atrL * (gold ? p.slBuf : 0.3), eq = (pj.sh + pj.bl) / 2, R = p.projBars, left = bars[Math.max(0, n - 11)].time;
    const sellSL = pj.sh + bufP, buySL = pj.bl - bufP, y1 = bull ? (pj.bh + pj.bl) / 2 : (pj.sh + pj.sl) / 2, y2 = bull ? pj.sl : pj.bh, y3 = eq, c1 = bull ? "#22C55E" : "#EF4444", c2 = bull ? "#EF4444" : "#22C55E";
    out.future = true;
    out.zones.push({ t1: left, o2: R + 10, top: pj.sh, bottom: pj.sl, color: "#EF4444", label: `SELL ZONE ${fmt(pj.sl)}–${fmt(pj.sh)}`, fill: 0.1 }, { t1: left, o2: R + 10, top: pj.bh, bottom: pj.bl, color: "#22C55E", label: `BUY ZONE ${fmt(pj.bl)}–${fmt(pj.bh)}`, fill: 0.1 });
    out.segments.push({ t1: left, o2: R + 10, price: eq, color: "#94A3B8", style: 3, text: `EQ 0.5 · ${fmt(eq)}` });
    out.segments.push({ o1: 0, o2: R + 10, price: sellSL, color: "#F59E0B", style: 2, text: `Sell SL ${fmt(sellSL)}` }, { o1: 0, o2: R + 10, price: buySL, color: "#F59E0B", style: 2, text: `Buy SL ${fmt(buySL)}` });
    texts.push({ o: 0, price: pj.sh, text: `Bear invalid: close > ${fmt(pj.sh)}`, color: "#EF4444", pos: "above" }, { o: 0, price: pj.bl, text: `Bull invalid: close < ${fmt(pj.bl)}`, color: "#EF4444", pos: "below" });
    out.paths = []; out.dots = [];
    if (pj.step <= 3) { const seg = Math.round(R / 3); let px = 0, py = price; for (let st = pj.step; st <= 3; st++) { const ty = st === 1 ? y1 : st === 2 ? y2 : y3, tc = st === 2 ? c1 : c2, tx = px + seg; out.paths.push({ pts: [{ o: px, price: py }, { o: tx, price: ty }], color: tc }); out.dots.push({ o: tx, price: ty, text: String(st), color: tc }); px = tx; py = ty; } }
    const stp = bull ? buySL : sellSL, rk = Math.abs(y1 - stp), finalR = bull ? (upCntLast >= 2 ? p.tpAligned : p.tpCounter) : (upCntLast <= 1 ? p.tpAligned : p.tpCounter);
    for (let k = 1; k <= p.tpCount; k++) { const y = bull ? y1 + rk * k : y1 - rk * k; out.segments.push({ o1: Math.round(R / 3), o2: R + 10, price: y, color: "#16A34A", style: k > finalR ? 3 : 2, opacity: k > finalR ? 0.55 : 1, text: `${bull ? "Buy" : "Sell"} TP${k} ${fmt(y)} (${k}R)` }); }
    texts.push({ o: 0, price: bull ? pj.bh : pj.sl, text: `Projection: ${bull ? "BULLISH" : "BEARISH"} · step ${Math.min(pj.step, 3)}/3`, color: c1, pos: bull ? "below" : "above" });
  }
  // dashboard
  if (p.dash) {
    const ar = (v) => (v > 0 ? "▲" : v < 0 ? "▼" : "–"), g1 = "#22C55E", r1 = "#EF4444", dd = bD(n - 1), h4v = b4(n - 1), h1v = b1(n - 1);
    const bias = dd > 0 && h4v > 0 && h1v > 0 ? ["BULLISH", g1] : dd <= 0 && h4v <= 0 && h1v <= 0 ? ["BEARISH", r1] : ["MIXED", "#94A3B8"];
    const cnt = (arr, bull) => arr.filter((z) => z.end == null && z.bull === bull).length, pd2 = prevDayAt(bars)(n - 1), nearPsy = Math.round(price / step) * step, bullLock = p.projBias === 1 || (p.projBias === 0 && pj.bias === 1);
    out.panel = { title: "KARYPTOC v6.6 · XAU", rows: [
      ["HTF Bias", bias[0], bias[1]], ["D/H4/H1", `D${ar(dd)}  H4${ar(h4v)}  H1${ar(h1v)}`, "#E5E7EB"], ["PDH / PDL", pd2 ? `${fmt(pd2.h)}  /  ${fmt(pd2.l)}` : "–", "#E5E7EB"],
      ["Swing", swTrend ? "Bullish ▲" : "Bearish ▼", swTrend ? g1 : r1], ["Projection", pj.sh != null ? `${bullLock ? "BULLISH" : "BEARISH"} (locked)` : "–", bullLock ? g1 : r1],
      ["Sell Zone", pj.sh != null ? `${fmt(pj.sl)} - ${fmt(pj.sh)}` : "–", r1], ["Buy Zone", pj.bh != null ? `${fmt(pj.bl)} - ${fmt(pj.bh)}` : "–", g1],
      ["In OB", `${cnt(obs, true)} bull / ${cnt(obs, false)} bear`, "#94A3B8"], ["In FVG", `${cnt(fvgs, true)} bull / ${cnt(fvgs, false)} bear`, "#94A3B8"], ["In IFVG", `${cnt(ifvgs, true)} bull / ${cnt(ifvgs, false)} bear`, "#94A3B8"],
      ["Buy Seq", ["Idle", "Sweep", "MSS", "Zone", "Fired"][bullSeq] || "Idle", bullSeq ? g1 : "#64748B"], ["Sell Seq", ["Idle", "Sweep", "MSS", "Zone", "Fired"][bearSeq] || "Idle", bearSeq ? r1 : "#64748B"],
      ["Buy Score", `${dashScores[0]}/20`, "#94A3B8"], ["Sell Score", `${dashScores[1]}/20`, "#94A3B8"], ["Signal", sigs.length && sigs[sigs.length - 1].i === n - 1 ? "FIRED" : "WAITING", "#F59E0B"],
      ["Sweep LB", `Base ${p.sweepBase}`, "#94A3B8"], ["HTF Levels", p.showHtf ? "ON — 60/240/D" : "OFF", "#F59E0B"], ["Key-Level Min", `Score ≥ ${p.kl ? p.klMin : 0} / 11`, "#F59E0B"],
      ["Gold Mode", gold ? `ON  ATR ${atrL.toFixed(2)}  min SL ${(atrL * p.minRisk).toFixed(2)}` : "OFF", gold ? g1 : "#64748B"], ["EMA / VWAP", `EMA ${eF[n - 1] > eS[n - 1] ? "▲" : "▼"}   VWAP ${useVw ? (price > vw[n - 1] ? "▲" : "▼") : "n/a"}`, "#E5E7EB"],
      ["Nearest PSY", `${nearPsy.toLocaleString("en-US")}  (${(price - nearPsy >= 0 ? "+" : "") + (price - nearPsy).toFixed(1)})`, "#E5E7EB"], ["Targets", `Long ${p.tpAligned}R  ·  Short ${p.tpCounter}R`, "#E5E7EB"],
    ] };
  }
  out.note = gold ? "Gold tuning on" : "Gold tuning off"; out.debug = dbg;
  return out;
}
