// Chart indicators. Each one is a pure function: bars in, drawing instructions out.
//   bars: [{time (unix seconds, MT5 server clock), open, high, low, close}]
//   returns { lines:[{key,color,width,style,data:[{time,value}],scale}], levels:[{price,color,title,style}],
//             zones:[{t1,t2|null,top,bottom,color,label}], markers:[{time,position,shape,color,text}],
//             segments:[{t1|null,t2|null,price,color,style,width,opacity,text}] }  (horizontal lines between two times)
// To add one of your own (for example a port of a Pine Script): add an entry to INDICATORS.
import { kPrecision, snrLite, ictSmc } from "./karyptoc.js";
import { krypt52 } from "./krypt52.js";
const EMPTY = () => ({ lines: [], levels: [], zones: [], markers: [], segments: [] });
const DAY = 86400;

function ema(bars, n) {
  const k = 2 / (n + 1), out = []; let prev = null;
  bars.forEach((b, i) => {
    prev = prev == null ? b.close : b.close * k + prev * (1 - k);
    if (i >= n - 1) out.push({ time: b.time, value: prev });
  });
  return out;
}
function sma(bars, n) {
  const out = []; let sum = 0;
  bars.forEach((b, i) => { sum += b.close; if (i >= n) sum -= bars[i - n].close; if (i >= n - 1) out.push({ time: b.time, value: sum / n }); });
  return out;
}
function atr(bars, n = 14) {
  let s = 0, c = 0;
  for (let i = Math.max(1, bars.length - n); i < bars.length; i++) {
    s += Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - bars[i - 1].close), Math.abs(bars[i].low - bars[i - 1].close)); c++;
  }
  return c ? s / c : 0;
}
const dayStart = (t) => Math.floor(t / DAY) * DAY;

export const INDICATORS = {
  ema: {
    name: "EMA", about: "Exponential moving average", params: [{ k: "period", label: "Period", def: 21, min: 2, max: 400 }], color: "#f5b842",
    compute: (bars, p, color) => ({ ...EMPTY(), lines: [{ key: "ema", color, width: 2, data: ema(bars, p.period) }] }),
  },
  sma: {
    name: "SMA", about: "Simple moving average", params: [{ k: "period", label: "Period", def: 50, min: 2, max: 400 }], color: "#38bdf8",
    compute: (bars, p, color) => ({ ...EMPTY(), lines: [{ key: "sma", color, width: 2, data: sma(bars, p.period) }] }),
  },
  boll: {
    name: "Bollinger Bands", about: "Mean and standard deviation bands", color: "#a78bfa",
    params: [{ k: "period", label: "Period", def: 20, min: 2, max: 200 }, { k: "mult", label: "Std dev", def: 2, min: 0.5, max: 5, step: 0.5 }],
    compute(bars, p, color) {
      const mid = [], up = [], lo = [];
      for (let i = p.period - 1; i < bars.length; i++) {
        let s = 0; for (let j = i - p.period + 1; j <= i; j++) s += bars[j].close;
        const m = s / p.period; let v = 0; for (let j = i - p.period + 1; j <= i; j++) v += (bars[j].close - m) ** 2;
        const sd = Math.sqrt(v / p.period), t = bars[i].time;
        mid.push({ time: t, value: m }); up.push({ time: t, value: m + p.mult * sd }); lo.push({ time: t, value: m - p.mult * sd });
      }
      return { ...EMPTY(), lines: [{ key: "u", color, width: 1, data: up }, { key: "m", color, width: 1, style: 2, data: mid }, { key: "l", color, width: 1, data: lo }] };
    },
  },
  vwap: {
    name: "VWAP (daily)", about: "Volume-weighted price, resets each day at 00:00 server time", params: [], color: "#2dd4bf",
    compute(bars, p, color) {
      const out = []; let cum = 0, vol = 0, d = -1;
      for (const b of bars) {
        const day = dayStart(b.time); if (day !== d) { d = day; cum = 0; vol = 0; }
        const v = b.volume > 0 ? b.volume : 1; cum += ((b.high + b.low + b.close) / 3) * v; vol += v; out.push({ time: b.time, value: cum / vol });
      }
      return { ...EMPTY(), lines: [{ key: "vwap", color, width: 2, data: out }] };
    },
  },
  pdhl: {
    name: "Previous day / week H-L", about: "Liquidity levels traders target", params: [], color: "#fb7185",
    compute(bars, p, color) {
      const out = EMPTY(); if (bars.length < 2) return out;
      const today = dayStart(bars[bars.length - 1].time), prev = dayStart(today - 1);
      const range = (a, b) => { const r = bars.filter((x) => x.time >= a && x.time < b); return r.length ? { h: Math.max(...r.map((x) => x.high)), l: Math.min(...r.map((x) => x.low)) } : null; };
      let d = range(prev, today); if (!d) { const prior = bars.filter((x) => x.time < today); if (prior.length) { const pd = dayStart(prior[prior.length - 1].time); d = range(pd, pd + DAY); } }
      if (d) { out.levels.push({ price: d.h, color, title: "PDH", style: 2 }, { price: d.l, color, title: "PDL", style: 2 }); }
      const wd = new Date(today * 1000).getUTCDay(), monThis = today - ((wd + 6) % 7) * DAY, w = range(monThis - 7 * DAY, monThis);
      if (w) out.levels.push({ price: w.h, color: "#fbbf24", title: "PWH", style: 1 }, { price: w.l, color: "#fbbf24", title: "PWL", style: 1 });
      return out;
    },
  },
  asia: {
    name: "Asian range", about: "High/low box of the Asian session (hours on the MT5 server clock; NY + 7)", color: "#60a5fa",
    params: [{ k: "from", label: "From hour", def: 3, min: 0, max: 23 }, { k: "to", label: "To hour", def: 7, min: 1, max: 24 }, { k: "days", label: "Days back", def: 3, min: 1, max: 10 }],
    compute(bars, p, color) {
      const out = EMPTY(), days = {};
      for (const b of bars) {
        const h = ((b.time % DAY) / 3600);
        if (h >= p.from && h < p.to) { const d = dayStart(b.time); const r = (days[d] ||= { h: -Infinity, l: Infinity, t1: b.time }); r.h = Math.max(r.h, b.high); r.l = Math.min(r.l, b.low); }
      }
      const keys = Object.keys(days).map(Number).sort((a, b) => a - b).slice(-p.days);
      keys.forEach((d, i) => { const r = days[d]; out.zones.push({ t1: r.t1, t2: i === keys.length - 1 ? null : d + DAY + p.to * 3600, top: r.h, bottom: r.l, color, label: "Asia" }); });
      return out;
    },
  },
  fvg: {
    name: "Fair value gaps", about: "Unfilled 3-candle imbalances (ICT)", color: "#34d399",
    params: [{ k: "max", label: "Show last", def: 6, min: 1, max: 20 }, { k: "minAtr", label: "Min size (x ATR)", def: 0.15, min: 0, max: 2, step: 0.05 }],
    compute(bars, p, color) {
      const out = EMPTY(), a = atr(bars), minSize = a * p.minAtr, found = [];
      for (let i = 2; i < bars.length; i++) {
        const x = bars[i - 2], z = bars[i];
        let g = null;
        if (z.low > x.high && z.low - x.high >= minSize) g = { bull: true, top: z.low, bottom: x.high };
        else if (z.high < x.low && x.low - z.high >= minSize) g = { bull: false, top: x.low, bottom: z.high };
        if (!g) continue;
        let filled = false;
        for (let j = i + 1; j < bars.length; j++) { if (g.bull ? bars[j].low <= g.bottom : bars[j].high >= g.top) { filled = true; break; } }
        if (!filled) found.push({ ...g, t1: bars[i - 1].time });
      }
      for (const g of found.slice(-p.max)) out.zones.push({ t1: g.t1, t2: null, top: g.top, bottom: g.bottom, color: g.bull ? "#34d399" : "#f87171", label: g.bull ? "FVG+" : "FVG-" });
      return out;
    },
  },
  swings: {
    name: "Swing highs / lows", about: "Fractal pivots (market structure)", color: "#fbbf24",
    params: [{ k: "len", label: "Bars each side", def: 3, min: 1, max: 15 }],
    compute(bars, p) {
      const out = EMPTY(), n = p.len;
      for (let i = n; i < bars.length - n; i++) {
        let hi = true, lo = true;
        for (let j = 1; j <= n; j++) { if (bars[i - j].high >= bars[i].high || bars[i + j].high > bars[i].high) hi = false; if (bars[i - j].low <= bars[i].low || bars[i + j].low < bars[i].low) lo = false; }
        if (hi) out.markers.push({ time: bars[i].time, position: "aboveBar", shape: "arrowDown", color: "#f87171", text: "" });
        if (lo) out.markers.push({ time: bars[i].time, position: "belowBar", shape: "arrowUp", color: "#34d399", text: "" });
      }
      return out;
    },
  },
  kprec: {
    name: "K-Precision (Karyptoc)", about: "Liquidity sweep, then EMA 9/21 shift. BUY/SELL with SL, TP1-3, A+/A/B grade. Port of your Pine script.", color: "#f5b842",
    params: [{ k: "fast", label: "Fast EMA", def: 9, min: 2, max: 100 }, { k: "slow", label: "Slow EMA", def: 21, min: 3, max: 200 }, { k: "swing", label: "Swing strength", def: 3, min: 2, max: 10 }, { k: "reclaim", label: "Candles to reclaim level", def: 3, min: 1, max: 10 }, { k: "win", label: "EMA cross within N candles", def: 10, min: 2, max: 50 }, { k: "usePD", label: "Prev-day H/L as liquidity (1/0)", def: 1, min: 0, max: 1 }, { k: "cont", label: "Continuation trigger (1/0)", def: 1, min: 0, max: 1 }, { k: "needSweep", label: "Require sweep (1/0)", def: 0, min: 0, max: 1 }, { k: "minGrade", label: "Min grade (0=B 1=A 2=A+)", def: 0, min: 0, max: 2 }, { k: "sessOnly", label: "London/NY only (1/0)", def: 0, min: 0, max: 1 }, { k: "cool", label: "Candles between signals", def: 3, min: 0, max: 50 }, { k: "slBuf", label: "SL buffer (xATR)", def: 0.2, min: 0, max: 3, step: 0.05 }, { k: "minRisk", label: "Min stop (xATR)", def: 0.6, min: 0.1, max: 5, step: 0.1 }, { k: "maxRisk", label: "Skip if stop wider (xATR)", def: 4, min: 0.5, max: 10, step: 0.25 }, { k: "tp1", label: "TP1 (R)", def: 1, min: 0.25, max: 10, step: 0.25 }, { k: "tp2", label: "TP2 (R)", def: 2, min: 0.5, max: 10, step: 0.25 }, { k: "tp3", label: "TP3 (R)", def: 3, min: 1, max: 10, step: 0.25 }, { k: "counter", label: "Counter-trend (0=block 1=TP2 2=TP3)", def: 1, min: 0, max: 2 }, { k: "be", label: "Breakeven (0=TP1 1=TP2 2=never)", def: 0, min: 0, max: 2 }, { k: "maxOpen", label: "Max open positions", def: 2, min: 1, max: 10 }, { k: "maxBars", label: "Time exit (candles)", def: 120, min: 5, max: 2000 }, { k: "e200", label: "EMA 200 (1/0)", def: 1, min: 0, max: 1 }, { k: "showVwap", label: "VWAP (1/0)", def: 1, min: 0, max: 1 }, { k: "showPD", label: "PDH/PDL lines (1/0)", def: 1, min: 0, max: 1 }, { k: "keep", label: "Position boxes shown", def: 40, min: 1, max: 150 }, { k: "sweepBars", label: "Sweep marks: last N candles", def: 600, min: 20, max: 3000 }, { k: "htf", label: "Trend timeframe (0=auto 1=1H 2=4H 3=D 4=W)", def: 3, min: 0, max: 4 }, { k: "htfLen", label: "HTF EMA length", def: 50, min: 5, max: 200 }, { k: "showSess", label: "Shade London/NY (1/0)", def: 0, min: 0, max: 1 }, { k: "showPos", label: "Position boxes (1/0)", def: 1, min: 0, max: 1 }, { k: "dash", label: "Dashboard (1/0)", def: 1, min: 0, max: 1 }],
    compute: (bars, p, _c, ctx) => kPrecision(bars, p, ctx),
  },
  snr: {
    name: "Malaysian SnR Lite (Karyptoc)", about: "Close-of-peak SnR levels, MISS + fresh-touch rules, breakout + retest trades. Port of your KRYPT·SnR v6 script; uses real 1H/4H/Daily candles from the server.", color: "#7C3AED",
    params: [{ k: "w", label: "Weekly (1/0)", def: 0, min: 0, max: 1 }, { k: "d", label: "Daily (1/0)", def: 1, min: 0, max: 1 }, { k: "h4", label: "4H (1/0)", def: 1, min: 0, max: 1 }, { k: "h1", label: "1H (1/0)", def: 1, min: 0, max: 1 }, { k: "m15", label: "15m (1/0)", def: 0, min: 0, max: 1 }, { k: "strength", label: "Level strength (candles each side)", def: 3, min: 1, max: 10 }, { k: "keepN", label: "Levels kept per side per timeframe", def: 2, min: 1, max: 5 }, { k: "gap", label: "Gap SnR: open-close junction (1/0)", def: 0, min: 0, max: 1 }, { k: "gapk", label: "Gap SnR: min body (x avg body)", def: 1.5, min: 0.5, max: 5, step: 0.1 }, { k: "flip", label: "Flip broken levels RBS/SBR (1/0)", def: 1, min: 0, max: 1 }, { k: "tol", label: "Touch tolerance (xATR)", def: 0.05, min: 0, max: 1, step: 0.01 }, { k: "lbl", label: "Labels on live levels (1/0)", def: 1, min: 0, max: 1 }, { k: "histall", label: "Mark every touch (1/0)", def: 0, min: 0, max: 1 }, { k: "fresh", label: "Fresh levels only (1/0)", def: 1, min: 0, max: 1 }, { k: "miss", label: "Require a MISS before the touch (1/0)", def: 1, min: 0, max: 1 }, { k: "sweep", label: "Require liquidity sweep SnR+LS (1/0)", def: 0, min: 0, max: 1 }, { k: "swlen", label: "Swing length for sweeps", def: 3, min: 2, max: 10 }, { k: "swmax", label: "Swing must be within (bars)", def: 30, min: 5, max: 200 }, { k: "bad", label: "Show invalid touches (1/0)", def: 0, min: 0, max: 1 }, { k: "flipT", label: "Trade flipped levels (1/0)", def: 0, min: 0, max: 1 }, { k: "trades", label: "Draw trades (1/0)", def: 1, min: 0, max: 1 }, { k: "entry", label: "Entry (0=breakout+retest 1=touch 2=engulfing)", def: 0, min: 0, max: 2 }, { k: "cbars", label: "Bars allowed for breakout/engulfing", def: 8, min: 1, max: 30 }, { k: "boLook", label: "Breakout: swing lookback (bars)", def: 5, min: 2, max: 30 }, { k: "rbars", label: "Bars allowed for the retest", def: 10, min: 1, max: 40 }, { k: "prof", label: "Precision filters (0=auto by chart tf 1=manual)", def: 0, min: 0, max: 1 }, { k: "bias", label: "Manual: only trade with HTF bias D+4H (1/0)", def: 0, min: 0, max: 1 }, { k: "htfOnly", label: "Manual: only levels from a higher tf than the chart (1/0)", def: 0, min: 0, max: 1 }, { k: "rejC", label: "Rejection candle must close with trade (1/0)", def: 1, min: 0, max: 1 }, { k: "minGrade", label: "Min grade (0=C 1=B 2=A 3=A+)", def: 0, min: 0, max: 3 }, { k: "tgt", label: "TP2 target (0=next SnR level 1=fixed RR)", def: 0, min: 0, max: 1 }, { k: "tp1", label: "TP1 (R)", def: 1, min: 0.25, max: 10, step: 0.25 }, { k: "rr", label: "TP2 (R)", def: 2, min: 0.5, max: 10, step: 0.25 }, { k: "minRR", label: "Next level: min RR", def: 2, min: 0.5, max: 10, step: 0.25 }, { k: "maxRR", label: "Next level: max RR", def: 5, min: 1, max: 10, step: 0.25 }, { k: "buf", label: "SL buffer beyond wick (xATR)", def: 0.1, min: 0, max: 2, step: 0.05 }, { k: "maxRisk", label: "Skip if stop wider than (xATR)", def: 2.5, min: 0.3, max: 10, step: 0.1 }, { k: "maxBars", label: "Close trade after (bars)", def: 40, min: 5, max: 300 }, { k: "minRisk", label: "Min stop distance (xATR)", def: 0.3, min: 0.1, max: 5, step: 0.1 }, { k: "minW", label: "Min box width (bars)", def: 15, min: 3, max: 100 }, { k: "cool", label: "Bars to wait after a trade ends", def: 10, min: 0, max: 100 }, { k: "showRes", label: "Show TP/SL result marks (1/0)", def: 0, min: 0, max: 1 }, { k: "keep", label: "Trades shown", def: 30, min: 1, max: 150 }],
    compute: (bars, p, _c, ctx) => snrLite(bars, p, ctx),
  },
  ictsmc: {
    name: "ICT/SMC v6.6 Gold (Karyptoc)", about: "Structure (BOS/CHoCH), scored OB/FVG/iFVG zones, round numbers, sweep to MSS to zone to retest signals. Core port of your Pine script.", color: "#22C55E",
    params: [{ k: "gold", label: "Gold tuning (1/0)", def: 1, min: 0, max: 1 }, { k: "fvgAtr", label: "Min FVG size (xATR, gold)", def: 0.15, min: 0.02, max: 2, step: 0.01 }, { k: "minRisk", label: "Min stop (xATR, gold)", def: 0.6, min: 0.1, max: 5, step: 0.1 }, { k: "slBuf", label: "Stop buffer (xATR)", def: 0.35, min: 0, max: 3, step: 0.05 }, { k: "showPsy", label: "Round-number levels (1/0)", def: 1, min: 0, max: 1 }, { k: "psyMode", label: "Where to draw (0=whole range 1=around price)", def: 0, min: 0, max: 1 }, { k: "psyLook", label: "Chart range lookback (bars)", def: 500, min: 50, max: 1500 }, { k: "psyCount", label: "Around price: levels above/below", def: 8, min: 1, max: 30 }, { k: "psy", label: "Minor step ($)", def: 25, min: 1, max: 500 }, { k: "psyMid", label: "Mid step ($)", def: 50, min: 2, max: 500 }, { k: "psyMajor", label: "Major step ($)", def: 100, min: 5, max: 1000 }, { k: "psyMajorOn", label: "Show major (1/0)", def: 1, min: 0, max: 1 }, { k: "psyMidOn", label: "Show mid (1/0)", def: 1, min: 0, max: 1 }, { k: "psyMinorOn", label: "Show minor (1/0)", def: 1, min: 0, max: 1 }, { k: "psyMicroOn", label: "Show micro (1/0)", def: 0, min: 0, max: 1 }, { k: "psyMicro", label: "Micro step ($)", def: 5, min: 0.5, max: 50, step: 0.5 }, { k: "psyLbl", label: "Price labels (1/0)", def: 1, min: 0, max: 1 }, { k: "psyMaxLv", label: "Max levels drawn", def: 80, min: 10, max: 150 }, { k: "showPd", label: "PDH/PDL/PWH/PWL (1/0)", def: 1, min: 0, max: 1 }, { k: "showVwap", label: "Session VWAP (1/0)", def: 1, min: 0, max: 1 }, { k: "showEma", label: "EMA fast/slow (1/0)", def: 1, min: 0, max: 1 }, { k: "showEmaSlow", label: "EMA trend/base (1/0)", def: 1, min: 0, max: 1 }, { k: "emaF", label: "Fast EMA", def: 9, min: 2, max: 100 }, { k: "emaS", label: "Slow EMA", def: 21, min: 3, max: 200 }, { k: "emaT", label: "Trend EMA", def: 50, min: 10, max: 300 }, { k: "emaB", label: "Base EMA", def: 200, min: 50, max: 500 }, { k: "showMs", label: "Swing BOS/CHoCH lines (1/0)", def: 1, min: 0, max: 1 }, { k: "msMax", label: "Structure lines kept", def: 10, min: 1, max: 60 }, { k: "kl", label: "Only high-probability zones (1/0)", def: 1, min: 0, max: 1 }, { k: "klMin", label: "Min zone score (0-11)", def: 5, min: 0, max: 11 }, { k: "sweepLb", label: "Sweep within N bars before zone", def: 10, min: 2, max: 50 }, { k: "ifvgDisp", label: "iFVG min inverting body (xATR)", def: 0.8, min: 0, max: 5, step: 0.1 }, { k: "obMax", label: "Max OBs per side", def: 5, min: 1, max: 50 }, { k: "iob", label: "Show internal OBs (1/0)", def: 1, min: 0, max: 1 }, { k: "iobLen", label: "iOB swing length", def: 3, min: 1, max: 10 }, { k: "iobMax", label: "Max iOBs per side (extra slots)", def: 6, min: 1, max: 100 }, { k: "iobMin", label: "Min iOB body (xATR)", def: 0.05, min: 0, max: 2, step: 0.05 }, { k: "obRange", label: "OB range (0=body 1=wick)", def: 0, min: 0, max: 1 }, { k: "obMitig", label: "Remove OB when (0=full close through 1=closes past 50%)", def: 0, min: 0, max: 1 }, { k: "obLook", label: "OB scan lookback (bars)", def: 10, min: 3, max: 30 }, { k: "obMinBody", label: "Min OB body (xATR)", def: 0.2, min: 0.05, max: 3, step: 0.05 }, { k: "fvg", label: "Show FVGs (1/0)", def: 1, min: 0, max: 1 }, { k: "fvgMax", label: "Max FVGs per side", def: 6, min: 1, max: 100 }, { k: "fvgPct", label: "Min FVG size (% price, non-gold)", def: 0.02, min: 0.005, max: 1, step: 0.005 }, { k: "ifvg", label: "Show iFVGs (1/0)", def: 0, min: 0, max: 1 }, { k: "ifvgMax", label: "Max iFVGs per side", def: 6, min: 1, max: 100 }, { k: "useVwap", label: "Use VWAP (needs real volume) (1/0)", def: 0, min: 0, max: 1 }, { k: "psyBand", label: "Major level band (± $)", def: 0.6, min: 0, max: 10, step: 0.1 }, { k: "showHhll", label: "HH/HL/LH/LL labels (1/0)", def: 1, min: 0, max: 1 }, { k: "hhLen", label: "Swing length (HH/HL)", def: 5, min: 2, max: 20 }, { k: "showLiq", label: "Liquidity lines (1/0)", def: 1, min: 0, max: 1 }, { k: "liqMax", label: "Live liquidity lines per side", def: 6, min: 1, max: 20 }, { k: "liqKeep", label: "Taken liquidity lines kept", def: 40, min: 0, max: 200 }, { k: "turn", label: "EMA x VWAP swing-turn signals (1/0)", def: 1, min: 0, max: 1 }, { k: "turnLb", label: "Swing-turn lookback (bars)", def: 8, min: 3, max: 30 }, { k: "showHtf", label: "HTF key levels (1/0)", def: 1, min: 0, max: 1 }, { k: "proj", label: "Projected path (1/0)", def: 1, min: 0, max: 1 }, { k: "projBias", label: "Path direction (0=auto 1=bull 2=bear)", def: 0, min: 0, max: 2 }, { k: "projBars", label: "Path length (bars ahead)", def: 40, min: 10, max: 150 }, { k: "dash", label: "Dashboard panel (1/0)", def: 1, min: 0, max: 1 }, { k: "signals", label: "Entry signals (1/0)", def: 1, min: 0, max: 1 }, { k: "showBC", label: "Show B/C grades (1/0)", def: 0, min: 0, max: 1 }, { k: "sweepBase", label: "Sweep lookback", def: 15, min: 3, max: 50 }, { k: "mssMax", label: "Sweep→MSS max bars", def: 8, min: 1, max: 30 }, { k: "zoneMax", label: "MSS→zone max bars", def: 10, min: 1, max: 30 }, { k: "retestMax", label: "Zone→retest max bars", def: 15, min: 1, max: 50 }, { k: "minRR", label: "Min RR to fire", def: 1.5, min: 0.5, max: 5, step: 0.25 }, { k: "tpAligned", label: "Final target with HTF (R)", def: 3, min: 1, max: 10, step: 0.25 }, { k: "tpCounter", label: "Final target vs HTF (R)", def: 2, min: 1, max: 10, step: 0.25 }, { k: "tpCount", label: "TP levels drawn", def: 5, min: 1, max: 5 }, { k: "boxes", label: "Draw position boxes (1/0)", def: 1, min: 0, max: 1 }, { k: "keep", label: "Signal boxes shown", def: 6, min: 1, max: 50 }],
    compute: (bars, p) => ictSmc(bars, p),
  },
  krypt52: {
    name: "KRYPT v5.2 Sessions + Killzones (Karyptoc)", about: "Asian/London/NY session boxes with carried H/L, 8 killzones (bright ★ London and NY entry windows), swing BOS/CHoCH, Strong/Weak High/Low, Premium/Discount. Defaults match your TradingView settings (boxes off); turn them on as needed. OB/iOB/FVG are rebuilt from your inputs, so they may differ slightly from TradingView. Signals: use the ICT/SMC v6.6 indicator.", color: "#22D3EE",
    params: [{ k: "days", label: "Days of sessions drawn", def: 3, min: 1, max: 10 }, { k: "srvOff", label: "Broker clock vs UTC in hours (0 = auto)", def: 0, min: 0, max: 4 }, { k: "showSess", label: "Session boxes (1/0)", def: 0, min: 0, max: 1 }, { k: "showHL", label: "Session H/L dotted + mid (1/0)", def: 1, min: 0, max: 1 }, { k: "showKz", label: "Killzone boxes (1/0)", def: 0, min: 0, max: 1 }, { k: "showEntry", label: "★ London/NY entry windows (1/0)", def: 1, min: 0, max: 1 }, { k: "showMs", label: "Swing BOS/CHoCH (1/0)", def: 0, min: 0, max: 1 }, { k: "swing", label: "Swing length (bars each side)", def: 10, min: 3, max: 30 }, { k: "msMax", label: "Structure lines kept", def: 8, min: 1, max: 40 }, { k: "showSW", label: "Strong/Weak High/Low (1/0)", def: 0, min: 0, max: 1 }, { k: "showPD", label: "Premium/Discount (1/0)", def: 0, min: 0, max: 1 }, { k: "showHtf", label: "HTF key levels H1/H4/D (1/0)", def: 1, min: 0, max: 1 }, { k: "showOb", label: "Swing order blocks (1/0)", def: 1, min: 0, max: 1 }, { k: "showIob", label: "Internal OBs iOB (1/0)", def: 1, min: 0, max: 1 }, { k: "obMax", label: "Max OBs per side", def: 15, min: 1, max: 40 }, { k: "obLook", label: "OB scan lookback (bars)", def: 15, min: 3, max: 30 }, { k: "obBody", label: "Min OB body (xATR)", def: 0.2, min: 0.05, max: 2, step: 0.05 }, { k: "minQ", label: "Strong zone quality % (min)", def: 60, min: 0, max: 100 }, { k: "showFvg", label: "Fair value gaps (1/0)", def: 1, min: 0, max: 1 }, { k: "showIfvg", label: "Inverted FVGs (1/0)", def: 0, min: 0, max: 1 }, { k: "fvgDisp", label: "Require displacement for FVG/IFVG (1/0)", def: 1, min: 0, max: 1 }, { k: "fvgPct", label: "Min FVG size (% of price)", def: 0.02, min: 0.005, max: 1, step: 0.005 }, { k: "fvgMax", label: "Max FVGs per side", def: 8, min: 1, max: 40 }, { k: "pdLb", label: "P/D range lookback (bars)", def: 50, min: 10, max: 500 }],
    compute: (bars, p, _c, ctx) => krypt52(bars, p, ctx),
  },
  rsi: {
    name: "RSI", about: "Momentum oscillator, drawn in the lower part of the chart", color: "#f472b6",
    params: [{ k: "period", label: "Period", def: 14, min: 2, max: 100 }],
    compute(bars, p, color) {
      const out = [], n = p.period; let g = 0, l = 0;
      for (let i = 1; i < bars.length; i++) {
        const d = bars[i].close - bars[i - 1].close, up = Math.max(d, 0), dn = Math.max(-d, 0);
        if (i <= n) { g += up / n; l += dn / n; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
        if (i >= n) out.push({ time: bars[i].time, value: l === 0 ? 100 : 100 - 100 / (1 + g / l) });
      }
      return { ...EMPTY(), lines: [{ key: "rsi", color, width: 1, data: out, scale: "rsi" }] };
    },
  },
};

export const SLOT_COUNT = 3;
export const defaultParams = (type) => Object.fromEntries((INDICATORS[type]?.params || []).map((x) => [x.k, x.def]));
export function computeSlot(slot, bars, ctx) {
  const def = INDICATORS[slot.type];
  if (!def || !slot.on || bars.length < 5) return EMPTY();
  const p = { ...defaultParams(slot.type), ...(slot.params || {}) };
  try { return def.compute(bars, p, slot.color || def.color, ctx); } catch { return EMPTY(); }
}
