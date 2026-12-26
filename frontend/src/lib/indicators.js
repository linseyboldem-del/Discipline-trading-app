// Chart indicators. Each one is a pure function: bars in, drawing instructions out.
//   bars: [{time (unix seconds, MT5 server clock), open, high, low, close}]
//   returns { lines:[{key,color,width,style,data:[{time,value}],scale}], levels:[{price,color,title,style}],
//             zones:[{t1,t2|null,top,bottom,color,label}], markers:[{time,position,shape,color,text}] }
// To add one of your own (for example a port of a Pine Script): add an entry to INDICATORS.
const EMPTY = () => ({ lines: [], levels: [], zones: [], markers: [] });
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
export function computeSlot(slot, bars) {
  const def = INDICATORS[slot.type];
  if (!def || !slot.on || bars.length < 5) return EMPTY();
  const p = { ...defaultParams(slot.type), ...(slot.params || {}) };
  try { return def.compute(bars, p, slot.color || def.color); } catch { return EMPTY(); }
}
