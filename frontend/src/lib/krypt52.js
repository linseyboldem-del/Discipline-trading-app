// Port of the first part of John's Pine script "ICT/SMC Institutional System [Karyptoc] v5.2" (KRYPT·v5.2):
//   S3 Sessions and killzones (Asian / London / NY boxes, dotted H/L carried forward, session mid-lines,
//      8 killzone boxes incl. the two bright "★ Entry" windows)
//   S4 Swing market structure (BOS / CHoCH, pivots 10/10) + Strong/Weak High/Low trailing lines
//   Premium / Discount zones with the equilibrium line
// The Pine script works in UTC hours. MT5 candle times are the BROKER clock written as if UTC, so every time is
// shifted back by the server offset first (auto: UTC+2 winter / UTC+3 summer, US daylight-saving dates, like XM).
const DAY = 86400;
const EMPTY = () => ({ lines: [], levels: [], zones: [], markers: [], segments: [], texts: [] });

const nthSunday = (y, m, n) => { const d = new Date(Date.UTC(y, m, 1)); const first = (7 - d.getUTCDay()) % 7; return Date.UTC(y, m, 1 + first + (n - 1) * 7) / 1000; };
function serverOffset(t, manual) {                       // seconds the broker clock is ahead of UTC
  if (manual) return manual * 3600;
  const y = new Date(t * 1000).getUTCFullYear();
  const dstOn = nthSunday(y, 2, 2), dstOff = nthSunday(y, 10, 1);   // 2nd Sun March .. 1st Sun Nov
  return (t >= dstOn && t < dstOff ? 3 : 2) * 3600;
}
const fmt = (v) => (Math.abs(v) >= 100 ? v.toFixed(2) : Math.abs(v) >= 1 ? v.toFixed(4) : v.toFixed(5));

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

// windows in UTC minutes: [from, to). `key` = toggle group
const SESSIONS = [
  { id: "asian", name: "Asian", from: 0, to: 480, color: "#FFD700" },
  { id: "london", name: "London", from: 420, to: 960, color: "#3B82F6" },
  { id: "ny", name: "New York", from: 660, to: 1200, color: "#22C55E" },
];
const KILLZONES = [
  { id: "kzA", name: "ASIAN KZ", from: 0, to: 240, color: "#F97316", w: 1 },
  { id: "kzLo", name: "LONDON KZ", from: 360, to: 540, color: "#22D3EE", w: 1 },
  { id: "kzLc", name: "LONDON CLOSE KZ", from: 840, to: 960, color: "#818CF8", w: 1 },
  { id: "kzNy", name: "NY KZ", from: 660, to: 840, color: "#4ADE80", w: 1 },
  { id: "kzNl", name: "NY LUNCH", from: 960, to: 1020, color: "#94A3B8", w: 1 },
  { id: "kzPm", name: "PM SESSION", from: 1020, to: 1200, color: "#A78BFA", w: 1 },
  { id: "lem", name: "★ LONDON ENTRY", from: 360, to: 480, color: "#00E5FF", w: 2, entry: true },
  { id: "nem", name: "★ NY ENTRY", from: 750, to: 840, color: "#00FF88", w: 2, entry: true },
];

// groups bars into windows (one run per day while the bar's UTC minute is inside [from,to))
function runs(bars, off, from, to) {
  const out = []; let cur = null;
  for (let i = 0; i < bars.length; i++) {
    const u = bars[i].time - off, m = Math.floor((u % DAY) / 60), day = Math.floor(u / DAY);
    const inside = m >= from && m < to;
    if (inside) {
      if (!cur || cur.day !== day) { cur = { day, i0: i, i1: i, h: bars[i].high, l: bars[i].low }; out.push(cur); }
      else { cur.i1 = i; cur.h = Math.max(cur.h, bars[i].high); cur.l = Math.min(cur.l, bars[i].low); }
    } else cur = null;
  }
  return out;
}

export function krypt52(bars, p) {
  const out = EMPTY(), n = bars.length; if (n < 30) return out;
  const tf = (() => { const d = []; for (let i = Math.max(1, n - 60); i < n; i++) { const x = bars[i].time - bars[i - 1].time; if (x > 0) d.push(x); } d.sort((a, b) => a - b); return d.length ? d[Math.floor(d.length / 2)] : 900; })();
  const intraday = tf <= 3600 * 4;
  const off = serverOffset(bars[n - 1].time, p.srvOff);
  const keepFrom = bars[n - 1].time - p.days * DAY;       // only the last N days, keeps the chart readable
  const tEnd = bars[n - 1].time;
  const ext = 50 * tf;

  if (intraday) {
    // ── sessions ──
    if (p.showSess) for (const s of SESSIONS) {
      for (const r of runs(bars, off, s.from, s.to)) {
        const t1 = bars[r.i0].time; if (t1 < keepFrom) continue;
        const live = r.i1 === n - 1, t2 = live ? null : bars[r.i1].time + tf;
        out.zones.push({ t1, t2, top: r.h, bottom: r.l, color: s.color, fill: 0.07, stroke: 0.4, label: s.name });
        if (p.showHL) {
          const mid = (r.h + r.l) / 2, e = (live ? tEnd : bars[r.i1].time) + ext;
          out.segments.push({ t1: bars[r.i1].time, t2: e, price: r.h, color: s.color, style: 3, opacity: 0.55 });
          out.segments.push({ t1: bars[r.i1].time, t2: e, price: r.l, color: s.color, style: 3, opacity: 0.55 });
          if (live) out.segments.push({ t1, t2: null, price: mid, color: s.color, style: 2, opacity: 0.45, text: s.name + " mid" });
        }
      }
    }
    // ── killzones ──
    for (const k of KILLZONES) {
      if (k.entry ? !p.showEntry : !p.showKz) continue;
      for (const r of runs(bars, off, k.from, k.to)) {
        const t1 = bars[r.i0].time; if (t1 < keepFrom) continue;
        const live = r.i1 === n - 1, t2 = live ? null : bars[r.i1].time + tf;
        out.zones.push({ t1, t2, top: r.h, bottom: r.l, color: k.color, fill: k.entry ? 0.2 : 0.12, stroke: k.entry ? 0.95 : 0.7, label: k.name });
      }
    }
  }

  // ── swing structure (pivots 10/10, BOS/CHoCH on the close one bar back, like the Pine code) ──
  const highs = bars.map((b) => b.high), lows = bars.map((b) => b.low);
  const ph = pivots(highs, p.swing, true), pl = pivots(lows, p.swing, false);
  let swH = null, swHi = 0, swL = null, swLi = 0, trend = true, tTop = null, tTopT = 0, tBot = null, tBotT = 0, shown = 0;
  const events = [];
  for (let i = 0; i < n; i++) {
    if (ph[i] != null) { swH = ph[i]; swHi = i - p.swing; }
    if (pl[i] != null) { swL = pl[i]; swLi = i - p.swing; }
    if (tTop == null || bars[i].high > tTop) { tTop = bars[i].high; tTopT = bars[i].time; }
    if (tBot == null || bars[i].low < tBot) { tBot = bars[i].low; tBotT = bars[i].time; }
    if (i < 2) continue;
    const c1 = bars[i - 1].close, c2 = bars[i - 2].close;
    const bull = swH != null && c1 > swH && c2 <= swH, bear = swL != null && c1 < swL && c2 >= swL;
    if (bull) { const choch = !trend; events.push({ bull: true, choch, lvl: swH, from: swHi, at: i - 1 }); trend = true; if (!choch) { tBot = bars[i].low; tBotT = bars[i].time; } }
    if (bear) { const choch = trend; events.push({ bull: false, choch, lvl: swL, from: swLi, at: i - 1 }); trend = false; if (!choch) { tTop = bars[i].high; tTopT = bars[i].time; } }
  }
  if (p.showMs) {
    for (const e of events.slice(-p.msMax)) {
      const col = e.choch ? (e.bull ? "#A855F7" : "#EC4899") : (e.bull ? "#22C55E" : "#EF4444");
      const t1 = bars[Math.max(0, e.from)].time, t2 = bars[e.at].time;
      out.segments.push({ t1, t2: e.choch ? t2 + 30 * tf : t2, price: e.lvl, color: col, width: e.choch ? 3 : 1, text: e.choch ? "CHoCH " + (e.bull ? "▲" : "▼") : "BOS " + (e.bull ? "▲" : "▼"), tcol: col });
    }
  }
  if (p.showSW && tTop != null && tBot != null) {
    const r = tEnd + 20 * tf;
    out.segments.push({ t1: tTopT, t2: r, price: tTop, color: "#EF4444", style: 3, opacity: trend ? 0.6 : 1, text: trend ? "Weak High" : "Strong High", tcol: "#EF4444" });
    out.segments.push({ t1: tBotT, t2: r, price: tBot, color: "#22C55E", style: 3, opacity: trend ? 1 : 0.6, text: trend ? "Strong Low" : "Weak Low", tcol: "#22C55E" });
  }

  // ── premium / discount over the last N bars ──
  let pdTxt = "—";
  if (p.showPD) {
    const s = bars.slice(Math.max(0, n - p.pdLb)), hi = Math.max(...s.map((b) => b.high)), lo = Math.min(...s.map((b) => b.low)), mid = (hi + lo) / 2, t1 = s[0].time;
    out.zones.push({ t1, t2: null, top: hi, bottom: mid, color: "#EF4444", fill: 0.06, stroke: 0.0, label: "Premium" });
    out.zones.push({ t1, t2: null, top: mid, bottom: lo, color: "#22C55E", fill: 0.06, stroke: 0.0, label: "Discount" });
    out.segments.push({ t1, t2: null, price: mid, color: "#94A3B8", style: 2, opacity: 0.8, text: "EQ " + fmt(mid), tcol: "#94A3B8" });
    const px = bars[n - 1].close; pdTxt = px > mid ? "Premium (" + Math.round(((px - lo) / (hi - lo)) * 100) + "%)" : "Discount (" + Math.round(((px - lo) / (hi - lo)) * 100) + "%)";
  }

  // note shown in the dashboard-free summary line (fed to the chart as a text label at the right edge)
  const nowU = tEnd - off, m = Math.floor((nowU % DAY) / 60);
  const act = KILLZONES.filter((k) => m >= k.from && m < k.to).map((k) => k.name.replace("★ ", ""));
  const sess = SESSIONS.filter((s) => m >= s.from && m < s.to).map((s) => s.name);
  out.note = `KRYPT v5.2 · server UTC+${off / 3600} · now: ${sess.join(" + ") || "off-session"}${act.length ? " · " + act.join(", ") : ""} · ${trend ? "swing trend UP" : "swing trend DOWN"} · ${pdTxt}`;
  return out;
}
