import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { createChart, CrosshairMode, LineStyle } from "lightweight-charts";
import { ArrowLeft, Play, Pause, StepForward, StepBack, RotateCcw, Shuffle, EyeOff, Eye, Download, ChevronDown, ChevronUp } from "lucide-react";
import { terminalApi } from "../lib/terminalApi";
import { useCatalog } from "../lib/useCatalog";
import { lotsForRisk, riskPerLot, pnlFor, fmtPrice, fmtMoney, fmtSigned, snapToTick } from "../lib/tradeMath";
import * as RE from "../lib/replayEngine";
import IndicatorLayer from "../components/terminal/IndicatorLayer";
import IndicatorMenu, { loadSlots } from "../components/terminal/IndicatorMenu";
import DrawingLayer from "../components/terminal/DrawingLayer";
import "../components/terminal/terminal.css";

const TF_SEC = { M5: 300, M15: 900, H1: 3600, H4: 14400, D1: 86400 };
const TF_LABEL = { M5: "5m", M15: "15m", H1: "1h", H4: "4h", D1: "D" };
const QUICK = ["GOLD", "EURUSD", "GBPUSD", "USDJPY", "US30Cash", "Nasdaq", "BTCUSD", "GER40Cash"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const p2 = (n) => String(n).padStart(2, "0");
const C = { bg: "#0a1124", text: "#8b9aba", grid: "#142039", border: "#22304f", up: "#26a69a", down: "#ef5350", buy: "#2f9e5b", sell: "#d9534f", pend: "#d6a53a" };
const toBar = (c) => ({ time: Math.floor(new Date(c.candle_time).getTime() / 1000), open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close) });
// broker (server) clock, shown as stored: replay does not convert time zones
const fmtT = (t) => { const d = new Date(t * 1000); return `${d.getUTCDate()} ${MON[d.getUTCMonth()]} '${String(d.getUTCFullYear()).slice(2)} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`; };
const fmtTick = (t, type) => { const d = new Date(t * 1000); return type === 0 ? String(d.getUTCFullYear()) : type === 1 ? MON[d.getUTCMonth()] : type === 2 ? String(d.getUTCDate()) : `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`; };
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };
const clone = (o) => JSON.parse(JSON.stringify(o));
const decimals = (n) => { const s = String(n); const i = s.indexOf("."); return i < 0 ? 0 : Math.min(8, s.length - i - 1); };

function atr14(b) { const n = 14; if (b.length < n + 1) return 0; let s = 0; for (let i = b.length - n; i < b.length; i++) s += Math.max(b[i].high - b[i].low, Math.abs(b[i].high - b[i - 1].close), Math.abs(b[i].low - b[i - 1].close)); return s / n; }

// ------------------------------------------------------------------------------------------------ chart
function ReplayChart({ pair, tf, visible, resetKey, lines, markers, spec, hideDates, onDragMove, onDragEnd, tools }) {
  const boxRef = useRef(null), chartRef = useRef(null), seriesRef = useRef(null), prevRef = useRef(null);
  const linesRef = useRef(new Map()), dragRef = useRef(null), barsRef = useRef([]), htfRef = useRef({});
  const [api, setApi] = useState(null);
  const [slots, setSlots] = useState(loadSlots);
  const live = useRef({});
  live.current = { lines, spec, onDragMove, onDragEnd, markers };
  barsRef.current = visible;

  useEffect(() => {
    const chart = createChart(boxRef.current, {
      autoSize: true,
      layout: { background: { color: C.bg }, textColor: C.text, fontSize: 12 },
      grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: C.border, scaleMargins: { top: 0.1, bottom: 0.1 } },
      timeScale: { borderColor: C.border, timeVisible: true, secondsVisible: false, rightOffset: 8 },
    });
    const series = chart.addCandlestickSeries({
      upColor: C.up, downColor: C.down, wickUpColor: C.up, wickDownColor: C.down, borderVisible: false, priceLineVisible: true,
      autoscaleInfoProvider: (orig) => {
        const res = orig(); if (!res) return res;
        let { minValue, maxValue } = res.priceRange; const span = Math.max(maxValue - minValue, 1e-9);
        for (const v of linesRef.current.values()) if (Math.abs(v.price - (minValue + maxValue) / 2) < span * 3) { minValue = Math.min(minValue, v.price); maxValue = Math.max(maxValue, v.price); }
        return { ...res, priceRange: { minValue, maxValue } };
      },
    });
    chartRef.current = chart; seriesRef.current = series; setApi({ chart, series });
    series.__redrawMarkers = () => { const m = [...(live.current.markers || []), ...(series.__indMarkers || [])].sort((a, b) => a.time - b.time); try { series.setMarkers(m); } catch { /* ignore */ } };
    return () => { chart.remove(); chartRef.current = null; seriesRef.current = null; linesRef.current.clear(); setApi(null); };
  }, []);

  useEffect(() => { seriesRef.current?.applyOptions({ priceFormat: { type: "price", precision: spec.digits, minMove: spec.tick_size } }); }, [spec.digits, spec.tick_size]);
  useEffect(() => {
    chartRef.current?.applyOptions({
      localization: { timeFormatter: hideDates ? () => "" : fmtT },
      timeScale: { tickMarkFormatter: hideDates ? () => "" : fmtTick },
    });
  }, [hideDates]);

  // candles: append one bar when the replay steps forward, otherwise reload the slice
  useEffect(() => {
    const series = seriesRef.current, chart = chartRef.current; if (!series) return;
    const n = visible.length, last = visible[n - 1], prev = prevRef.current;
    if (prev && prev.key === resetKey && n === prev.n + 1 && prev.last === visible[n - 2]?.time) series.update(last);
    else {
      series.setData(visible);
      if (!prev || prev.key !== resetKey) chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 130), to: n + 8 });
    }
    prevRef.current = { key: resetKey, n, last: last?.time };
    series.__redrawMarkers?.();
  }, [visible, resetKey]);
  useEffect(() => { seriesRef.current?.__redrawMarkers?.(); }, [markers]);

  // price lines (positions, pending orders, the ticket's draft)
  const syncLines = () => {
    const series = seriesRef.current; if (!series) return;
    const want = live.current.lines, keep = new Set(want.map((w) => w.key));
    for (const [k, v] of linesRef.current) if (!keep.has(k) && dragRef.current?.key !== k) { series.removePriceLine(v.line); linesRef.current.delete(k); }
    for (const w of want) {
      if (dragRef.current?.key === w.key) continue;
      const o = { price: w.price, color: w.color, lineWidth: w.width || 1, lineStyle: w.dashed ? LineStyle.Dashed : LineStyle.Solid, axisLabelVisible: true, title: w.title };
      const cur = linesRef.current.get(w.key);
      if (cur) { cur.line.applyOptions(o); cur.drag = w.drag; cur.price = w.price; } else linesRef.current.set(w.key, { line: series.createPriceLine(o), drag: w.drag, price: w.price });
    }
  };
  const linesSig = JSON.stringify(lines);
  useEffect(syncLines, [linesSig, api]);

  // drag SL / TP / entry lines
  useEffect(() => {
    const el = boxRef.current;
    const yOf = (e) => e.clientY - el.getBoundingClientRect().top;
    const nearest = (y) => { let best = null; for (const [key, v] of linesRef.current) { if (!v.drag) continue; const cy = seriesRef.current.priceToCoordinate(v.price); if (cy == null) continue; const d = Math.abs(cy - y); if (d <= 7 && (!best || d < best.d)) best = { key, v, d }; } return best; };
    const nav = (on) => chartRef.current?.applyOptions({ handleScroll: on, handleScale: on });
    const down = (e) => { if (e.button !== 0) return; const hit = nearest(yOf(e)); if (!hit) return; dragRef.current = { key: hit.key, v: hit.v, start: hit.v.price }; nav(false); e.stopPropagation(); };
    const move = (e) => {
      const d = dragRef.current;
      if (!d) { el.style.cursor = nearest(yOf(e)) ? "ns-resize" : ""; return; }
      const raw = seriesRef.current.coordinateToPrice(yOf(e)); if (raw == null) return;
      const price = snapToTick(raw, live.current.spec); d.v.price = price; d.v.line.applyOptions({ price });
      if (d.v.drag.kind === "draft") live.current.onDragMove?.(d.v.drag, Number(price.toFixed(live.current.spec.digits)));
    };
    const up = () => {
      const d = dragRef.current; if (!d) return; dragRef.current = null; nav(true);
      const { spec, onDragEnd } = live.current;
      if (Math.abs(d.v.price - d.start) < spec.tick_size / 2) return;
      const ok = onDragEnd?.(d.v.drag, Number(d.v.price.toFixed(spec.digits)));
      if (ok === false) { d.v.price = d.start; d.v.line.applyOptions({ price: d.start }); }
    };
    el.addEventListener("mousedown", down, true); window.addEventListener("mousemove", move); window.addEventListener("mouseup", up);
    return () => { el.removeEventListener("mousedown", down, true); window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); };
  }, []);

  return (
    <div className="tm-chartwrap">
      <div ref={boxRef} className="tm-chart" data-testid="replay-chart" title="Drag the dashed SL / TP lines to move them" />
      {tools && api && <IndicatorLayer chart={api.chart} series={api.series} barsRef={barsRef} slots={slots} htfRef={htfRef} pair={pair} />}
      {tools && <IndicatorMenu slots={slots} setSlots={setSlots} />}
      {tools && api && <DrawingLayer chart={api.chart} series={api.series} barsRef={barsRef} tfSec={TF_SEC[tf] || 900} pair={`replay_${pair}`} digits={spec.digits} />}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ page
export default function Replay() {
  const catalog = useCatalog();
  const [pair, setPair] = useState(() => localStorage.getItem("rp_pair") || "GOLD");
  const [pairInput, setPairInput] = useState(pair);
  const [tf, setTf] = useState(() => localStorage.getItem("rp_tf") || "M15");
  const [all, setAll] = useState([]);
  const [bridgeSpec, setBridgeSpec] = useState(null);
  const [tickValue, setTickValue] = useState(() => load("rp_tv_" + (localStorage.getItem("rp_pair") || "GOLD"), ""));
  const [loadErr, setLoadErr] = useState("");
  const [loading, setLoading] = useState(false);
  const [cur, setCur] = useState(0);
  const [startIdx, setStartIdx] = useState(0);
  const [resetKey, setResetKey] = useState(0);
  const [balanceIn, setBalanceIn] = useState(() => load("rp_balance", 10000));
  const [spreadPts, setSpreadPts] = useState(() => load("rp_spread", 0));
  const [sim, setSim] = useState(() => RE.createSim({ balance: load("rp_balance", 10000) }));
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(2);
  const [pauseOnTrade, setPauseOnTrade] = useState(true);
  const [hideDates, setHideDates] = useState(false);
  const [toast, setToast] = useState(null);
  const [tab, setTab] = useState("trades");
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("rp_collapsed") === "1");
  const toggleBottom = (v) => setCollapsed((c) => { const n = typeof v === "boolean" ? v : !c; try { localStorage.setItem("rp_collapsed", n ? "1" : "0"); } catch {} return n; });
  const [jump, setJump] = useState("");
  // order ticket
  const [side, setSide] = useState("long");
  const [otype, setOtype] = useState("market");
  const [price, setPrice] = useState("");
  const [sl, setSl] = useState("");
  const [tp, setTp] = useState("");
  const [riskPct, setRiskPct] = useState(() => String(load("rp_risk", 1)));
  const [lotsIn, setLotsIn] = useState("");

  const hist = useRef([]);
  const S = useRef({});
  const toastT = useRef(null);
  const say = useCallback((text, kind = "info") => { setToast({ text, kind }); clearTimeout(toastT.current); toastT.current = setTimeout(() => setToast(null), 4000); }, []);

  // contract: from the MT5 bridge when it is running, otherwise an estimate from the price data (editable $ per tick)
  const spec = useMemo(() => {
    if (bridgeSpec) return bridgeSpec;
    const d = all.length ? Math.max(...all.slice(0, 300).map((b) => decimals(b.close))) : 2;
    return { tick_size: Math.pow(10, -d), tick_value: Number(tickValue) > 0 ? Number(tickValue) : 1, digits: d, volume_min: 0.01, volume_step: 0.01, volume_max: 100, __estimated: true };
  }, [bridgeSpec, all, tickValue]);
  const spreadPx = Number(spreadPts) * spec.tick_size;
  S.current = { all, cur, sim, spec, pauseOnTrade, balanceIn, spreadPx };

  // ---- load candles + spec ---------------------------------------------------------
  useEffect(() => {
    let alive = true; setLoading(true); setLoadErr(""); setPlaying(false);
    (async () => {
      try {
        const [{ candles }, q] = await Promise.all([terminalApi.candles(pair, tf, 5000), terminalApi.quotes([pair]).catch(() => null)]);
        if (!alive) return;
        const bars = candles.map(toBar).filter((b) => b.time);
        setBridgeSpec(q?.specs?.[pair] || null);
        setTickValue(load("rp_tv_" + pair, ""));
        setAll(bars);
        if (bars.length < 400) { setLoadErr(`Only ${bars.length} ${tf} candles are stored for ${pair}. Open it in the Terminal (or add it to the scanner) and let the bridge backfill, or pick another timeframe.`); return; }
        const i = 200 + Math.floor(Math.random() * Math.max(1, Math.floor(bars.length * 0.75) - 200));
        begin(bars, i);
      } catch (e) { if (alive) setLoadErr(e.message || "Could not load candles"); }
      finally { if (alive) setLoading(false); }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pair, tf]);

  function begin(bars, i) {
    hist.current = [];
    const s = RE.createSim({ balance: Number(S.current.balanceIn) || 10000, spread: S.current.spreadPx || 0 });
    S.current = { ...S.current, all: bars, cur: i, sim: s };
    setStartIdx(i); setCur(i); setSim(s); setResetKey((k) => k + 1); setPlaying(false); setSl(""); setTp(""); setPrice(""); setLotsIn("");
  }
  const restart = () => begin(S.current.all, startIdx);
  const randomStart = () => { const n = S.current.all.length; begin(S.current.all, 200 + Math.floor(Math.random() * Math.max(1, Math.floor(n * 0.75) - 200))); };
  const goDate = () => { if (!jump) return; const t = Math.floor(new Date(jump + "T00:00:00Z").getTime() / 1000); const a = S.current.all; let i = a.findIndex((b) => b.time >= t); if (i < 0) return say("That date is after the last stored candle", "bad"); begin(a, Math.max(200, i)); };

  // ---- stepping --------------------------------------------------------------------
  const forward = useCallback(() => {
    const { all: a, cur: c, sim: s0, spec: sp } = S.current;
    if (c + 1 >= a.length) { setPlaying(false); say("End of the stored history", "info"); return false; }
    const idx = c + 1; hist.current.push({ cur: c, sim: JSON.stringify(s0) }); if (hist.current.length > 3000) hist.current.shift();
    const next = clone(s0); const ev = RE.stepBar(next, a[idx], idx, sp);
    S.current = { ...S.current, cur: idx, sim: next }; setCur(idx); setSim(next);
    for (const e of ev) {
      if (e.type === "filled") say(`${e.position.side === "long" ? "Buy" : "Sell"} order filled at ${fmtPrice(e.position.entry, sp)}`, "info");
      else say(`${e.type === "target" ? "Target hit" : "Stopped out"}: ${e.trade.r >= 0 ? "+" : ""}${e.trade.r.toFixed(2)}R (${fmtSigned(e.trade.pnl)})`, e.trade.pnl >= 0 ? "good" : "bad");
    }
    if (ev.length && S.current.pauseOnTrade) setPlaying(false);
    return true;
  }, [say]);
  const back = useCallback(() => {
    const h = hist.current.pop(); if (!h) return;
    const s = JSON.parse(h.sim); S.current = { ...S.current, cur: h.cur, sim: s }; setCur(h.cur); setSim(s);
  }, []);
  useEffect(() => { if (!playing) return; const t = setInterval(() => { if (!forward()) setPlaying(false); }, 1000 / speed); return () => clearInterval(t); }, [playing, speed, forward]);
  useEffect(() => {
    const k = (e) => {
      if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
      if (e.code === "Space") { e.preventDefault(); setPlaying((p) => !p); } else if (e.code === "ArrowRight") { setPlaying(false); forward(); } else if (e.code === "ArrowLeft") { setPlaying(false); back(); }
    };
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  }, [forward, back]);

  // ---- derived -------------------------------------------------------------------
  const visible = useMemo(() => all.slice(0, cur + 1), [all, cur]);
  const bar = all[cur];
  const atr = useMemo(() => atr14(visible), [visible]);
  const ready = !!bar && !loadErr;
  const long = side === "long";
  const entry = !bar ? NaN : otype === "market" ? (long ? bar.close + sim.spread : bar.close) : Number(price);
  const slN = sl === "" ? null : Number(sl), tpN = tp === "" ? null : Number(tp);
  const calc = useMemo(() => {
    if (!(entry > 0) || slN == null || !(Math.abs(entry - slN) > 0)) return null;
    const auto = lotsForRisk({ balance: sim.balance, riskPct: Number(riskPct) || 1, entry, sl: slN }, spec);
    const lots = lotsIn !== "" && Number(lotsIn) > 0 ? Number(lotsIn) : auto;
    const risk = lots * riskPerLot(entry, slN, spec);
    return { auto, lots, risk, riskPct: (risk / sim.balance) * 100, rr: tpN != null ? Math.abs(tpN - entry) / Math.abs(entry - slN) : null };
  }, [entry, slN, tpN, riskPct, lotsIn, sim.balance, spec]);

  function pickSide(next) {
    setSide(next);
    if (sl === "" && tp === "" && atr > 0 && bar) {
      const ref = otype === "market" ? (next === "long" ? bar.close + sim.spread : bar.close) : Number(price); if (!(ref > 0)) return;
      const d = atr * 1.5, dir = next === "long" ? 1 : -1, r = (v) => Number(snapToTick(v, spec).toFixed(spec.digits));
      setSl(String(r(ref - dir * d))); setTp(String(r(ref + dir * d * 2.2)));
    }
  }
  function place() {
    if (!calc) return say("Set a stop loss first", "bad");
    const next = clone(sim);
    const r = RE.placeOrder(next, { side, type: otype, price, sl: slN, tp: tpN, lots: calc.lots }, bar, spec, cur);
    if (r.error) return say(r.error, "bad");
    S.current = { ...S.current, sim: next }; setSim(next); setSl(""); setTp(""); setLotsIn("");
    say(r.position ? `${long ? "Bought" : "Sold"} ${calc.lots} at ${fmtPrice(r.position.entry, spec)}` : `${otype} order placed at ${price}`, "good");
  }
  const mutate = (fn) => { const next = clone(S.current.sim); const r = fn(next); if (r?.error) { say(r.error, "bad"); return false; } S.current = { ...S.current, sim: next }; setSim(next); return true; };
  const A = { // actions on positions / orders
    close: (id) => mutate((s) => RE.closePosition(s, id, bar, spec, cur)),
    half: (id) => mutate((s) => { const a = RE.partialClose(s, id, 0.5, bar, spec); return a.error ? a : RE.breakeven(s, id, bar, spec); }),
    be: (id) => mutate((s) => RE.breakeven(s, id, bar, spec)),
    cancel: (id) => mutate((s) => RE.cancelOrder(s, id)),
    closeAll: () => mutate((s) => RE.closeAll(s, bar, spec, cur)),
  };

  // lines on the chart
  const lines = useMemo(() => {
    if (!bar) return [];
    const out = [];
    for (const p of sim.positions) {
      const f = pnlFor(p.side, p.entry, RE.exitPx(sim, p.side, bar), p.lots, spec) + p.realized, rr = p.risk0 > 0 ? f / p.risk0 : 0;
      out.push({ key: `e${p.id}`, price: p.entry, color: f >= 0 ? C.buy : C.sell, width: 2, title: `${p.side === "long" ? "BUY" : "SELL"} ${p.lots}  ${fmtSigned(f)}  ${rr >= 0 ? "+" : ""}${rr.toFixed(2)}R` });
      out.push({ key: `s${p.id}`, price: p.sl, color: C.sell, dashed: true, title: `SL ${fmtSigned(pnlFor(p.side, p.entry, p.sl, p.lots, spec))}`, drag: { kind: "pos", id: p.id, field: "sl" } });
      if (p.tp != null) out.push({ key: `t${p.id}`, price: p.tp, color: C.buy, dashed: true, title: `TP ${fmtSigned(pnlFor(p.side, p.entry, p.tp, p.lots, spec))}`, drag: { kind: "pos", id: p.id, field: "tp" } });
    }
    for (const o of sim.orders) {
      out.push({ key: `oe${o.id}`, price: o.price, color: C.pend, title: `${o.side === "long" ? "BUY" : "SELL"} ${o.type.toUpperCase()} ${o.lots}`, drag: { kind: "ord", id: o.id, field: "price" } });
      out.push({ key: `os${o.id}`, price: o.sl, color: C.sell, dashed: true, title: "SL", drag: { kind: "ord", id: o.id, field: "sl" } });
      if (o.tp != null) out.push({ key: `ot${o.id}`, price: o.tp, color: C.buy, dashed: true, title: "TP", drag: { kind: "ord", id: o.id, field: "tp" } });
    }
    const ok = (v) => v != null && isFinite(v);
    if (ok(slN) || ok(tpN)) {
      const money = (p) => (calc && ok(p) ? calc.lots * riskPerLot(entry, p, spec) : null);
      if (otype !== "market" && ok(entry) && entry > 0) out.push({ key: "d:en", price: entry, color: C.pend, title: `${long ? "BUY" : "SELL"} ${otype.toUpperCase()}`, drag: { kind: "draft", field: "price" } });
      if (ok(slN)) out.push({ key: "d:sl", price: slN, color: C.sell, dashed: true, width: 2, title: `SL ${money(slN) != null ? "-$" + money(slN).toFixed(2) : ""}${calc ? " · " + calc.lots + " lots · " + calc.riskPct.toFixed(2) + "%" : ""}`, drag: { kind: "draft", field: "sl" } });
      if (ok(tpN)) out.push({ key: "d:tp", price: tpN, color: C.buy, dashed: true, width: 2, title: `TP ${money(tpN) != null ? "+$" + money(tpN).toFixed(2) : ""}${calc?.rr != null ? " · " + calc.rr.toFixed(2) + "R" : ""}`, drag: { kind: "draft", field: "tp" } });
    }
    return out;
  }, [sim, bar, slN, tpN, entry, otype, long, calc, spec]);
  const markers = useMemo(() => {
    const m = [];
    for (const t of sim.closed) {
      const L = t.side === "long";
      m.push({ time: t.openedTime, position: L ? "belowBar" : "aboveBar", shape: L ? "arrowUp" : "arrowDown", color: L ? C.buy : C.sell, text: L ? "BUY" : "SELL" });
      m.push({ time: t.closedTime, position: L ? "aboveBar" : "belowBar", shape: "circle", color: t.pnl >= 0 ? C.up : C.down, text: `${t.r >= 0 ? "+" : ""}${t.r.toFixed(1)}R` });
    }
    for (const p of sim.positions) m.push({ time: p.openedTime, position: p.side === "long" ? "belowBar" : "aboveBar", shape: p.side === "long" ? "arrowUp" : "arrowDown", color: p.side === "long" ? C.buy : C.sell, text: p.side === "long" ? "BUY" : "SELL" });
    return m;
  }, [sim]);

  const onDragMove = (d, px) => { if (d.field === "sl") setSl(String(px)); else if (d.field === "tp") setTp(String(px)); else if (d.field === "price") setPrice(String(px)); };
  const onDragEnd = (d, px) => {
    if (d.kind === "draft") { onDragMove(d, px); return true; }
    return mutate((s) => RE.modify(s, d.id, { [d.field]: px }, bar, spec));
  };

  const st = RE.stats(sim), eq = bar ? RE.equity(sim, bar, spec) : sim.balance;
  const csv = () => {
    const rows = [["id", "side", "lots", "entry", "exit", "sl", "tp", "pnl", "R", "reason", "opened", "closed"], ...sim.closed.map((t) => [t.id, t.side, t.lots, t.entry, t.exit, t.sl0, t.tp0 ?? "", t.pnl, t.r, t.reason, fmtT(t.openedTime), fmtT(t.closedTime)])];
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([rows.map((r) => r.join(",")).join("\n")], { type: "text/csv" })); a.download = `replay-${pair}-${tf}.csv`; a.click();
  };
  const applyPair = (p) => { const v = String(p || "").trim(); if (!v) return; localStorage.setItem("rp_pair", v); setPair(v); setPairInput(v); };
  const symbols = useMemo(() => (catalog.instruments || []).map((i) => i.symbol).slice(0, 800), [catalog]);

  return (
    <div className="tm-root">
      <header className="tm-top">
        <Link to="/" className="tm-back"><ArrowLeft size={14} /> App</Link>
        <b style={{ fontSize: 15 }}>Bar replay</b>
        <input className="tm-input" style={{ width: 120, fontWeight: 600 }} list="rp-syms" value={pairInput} onChange={(e) => setPairInput(e.target.value)} onKeyDown={(e) => e.key === "Enter" && applyPair(pairInput)} onBlur={() => pairInput !== pair && applyPair(pairInput)} aria-label="Symbol" />
        <datalist id="rp-syms">{[...new Set([...QUICK, ...symbols])].map((s) => <option key={s} value={s} />)}</datalist>
        <div className="tm-tabs inline">{["M5", "M15", "H1", "H4"].map((t) => <button key={t} className={tf === t ? "on" : ""} onClick={() => { localStorage.setItem("rp_tf", t); setTf(t); }}>{TF_LABEL[t]}</button>)}</div>
        <span className="tm-muted">{bar ? (hideDates ? "date hidden" : fmtT(bar.time)) : ""}{all.length ? `  ·  bar ${cur + 1} of ${all.length}` : ""}</span>
        <span className="tm-badge ok" style={{ marginLeft: "auto" }}>Practice only: no real orders</span>
      </header>

      <div className="rp-bar">
        <button className="rp-btn" onClick={() => { setPlaying(false); back(); }} disabled={!ready || !hist.current.length} title="Step back one bar (Left arrow)"><StepBack size={15} /></button>
        <button className="rp-btn primary" onClick={() => setPlaying((p) => !p)} disabled={!ready} title="Play / pause (Space)">{playing ? <Pause size={15} /> : <Play size={15} />}{playing ? "Pause" : "Play"}</button>
        <button className="rp-btn" onClick={() => { setPlaying(false); forward(); }} disabled={!ready} title="Next bar (Right arrow)"><StepForward size={15} /></button>
        <label className="rp-lbl">Speed <select className="tm-select" style={{ minWidth: 70 }} value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>{[0.5, 1, 2, 5, 10, 20].map((v) => <option key={v} value={v}>{v} bar/s</option>)}</select></label>
        <label className="rp-lbl"><input type="checkbox" checked={pauseOnTrade} onChange={(e) => setPauseOnTrade(e.target.checked)} /> pause on fill / stop / target</label>
        <span className="rp-sep" />
        <button className="rp-btn" onClick={randomStart} disabled={!all.length} title="Jump to a random moment in the history"><Shuffle size={14} /> Random start</button>
        <label className="rp-lbl">Go to <input type="date" className="tm-input" value={jump} onChange={(e) => setJump(e.target.value)} /></label>
        <button className="rp-btn" onClick={goDate} disabled={!jump}>Go</button>
        <button className="rp-btn" onClick={restart} disabled={!all.length} title="Start this session over at the same moment"><RotateCcw size={14} /> Restart</button>
        <button className={`rp-btn ${hideDates ? "on" : ""}`} onClick={() => setHideDates((v) => !v)} title="Hide the date and time so you cannot recognise the moment (blind test)">{hideDates ? <EyeOff size={14} /> : <Eye size={14} />} {hideDates ? "Dates hidden" : "Hide dates"}</button>
      </div>

      {spec.__estimated && ready && (
        <div className="rp-note">MT5 bridge not reachable for contract specs, so lot size uses an estimate: <label>$ per tick per 1 lot <input className="tm-input" style={{ width: 70 }} value={tickValue} placeholder="1" onChange={(e) => { setTickValue(e.target.value); save("rp_tv_" + pair, e.target.value); }} /></label> tick {spec.tick_size}. Set the real value (Market Watch → Specification) for exact sizing, or start the bridge.</div>
      )}

      <div className="tm-body">
        <div className="tm-main">
          <div className="tm-chartarea">
            {(loading || loadErr || !all.length) && <div className="rp-msg">{loading ? "Loading candles…" : loadErr || "No candles"}</div>}
            <ReplayChart pair={pair} tf={tf} visible={visible} resetKey={resetKey} lines={lines} markers={markers} spec={spec} hideDates={hideDates} onDragMove={onDragMove} onDragEnd={onDragEnd} tools />
            {toast && <div className={`rp-toast ${toast.kind}`}>{toast.text}</div>}
          </div>
          <div className={`rp-bottom${collapsed ? " collapsed" : ""}`}>
            <div className="tm-tabs">{[["trades", `Trades (${st.trades})`], ["open", `Open (${sim.positions.length + sim.orders.length})`]].map(([k, l]) => <button key={k} className={tab === k ? "on" : ""} onClick={() => { if (tab === k && !collapsed) toggleBottom(true); else { setTab(k); toggleBottom(false); } }}>{l}</button>)}
              <span style={{ marginLeft: "auto" }} /><button className="rp-btn" onClick={csv} disabled={!sim.closed.length}><Download size={13} /> CSV</button><button className="rp-btn" title={collapsed ? "Show trades panel" : "Hide trades panel"} onClick={() => toggleBottom()}>{collapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}</button></div>
            {!collapsed && <div className="rp-scroll">
              {tab === "open" && (sim.positions.length + sim.orders.length === 0 ? <p className="tm-muted tm-pad">No open trades. Press BUY or SELL in the ticket, drag the dashed stop and target, then Place.</p> : (
                <table className="rp-tbl"><thead><tr><th>Side</th><th>Lots</th><th>Entry</th><th>SL</th><th>TP</th><th>Floating</th><th>R</th><th /></tr></thead><tbody>
                  {sim.positions.map((p) => { const f = pnlFor(p.side, p.entry, RE.exitPx(sim, p.side, bar), p.lots, spec) + p.realized; const r = p.risk0 > 0 ? f / p.risk0 : 0; return (
                    <tr key={p.id}><td className={p.side === "long" ? "up" : "down"}>{p.side === "long" ? "BUY" : "SELL"}</td><td>{p.lots}</td><td>{fmtPrice(p.entry, spec)}</td><td>{fmtPrice(p.sl, spec)}</td><td>{p.tp != null ? fmtPrice(p.tp, spec) : "—"}</td><td className={f >= 0 ? "up" : "down"}>{fmtSigned(f)}</td><td className={r >= 0 ? "up" : "down"}>{r.toFixed(2)}</td>
                      <td className="rp-acts"><button onClick={() => A.half(p.id)} title="Close half and move the stop to breakeven">½ + BE</button><button onClick={() => A.be(p.id)}>BE</button><button onClick={() => A.close(p.id)}>Close</button></td></tr>); })}
                  {sim.orders.map((o) => <tr key={o.id}><td className="tm-muted">{o.side === "long" ? "BUY" : "SELL"} {o.type}</td><td>{o.lots}</td><td>{fmtPrice(o.price, spec)}</td><td>{fmtPrice(o.sl, spec)}</td><td>{o.tp != null ? fmtPrice(o.tp, spec) : "—"}</td><td /><td /><td className="rp-acts"><button onClick={() => A.cancel(o.id)}>Cancel</button></td></tr>)}
                </tbody></table>))}
              {tab === "trades" && (sim.closed.length === 0 ? <p className="tm-muted tm-pad">Closed trades appear here with their result in R.</p> : (
                <table className="rp-tbl"><thead><tr><th>#</th><th>Side</th><th>Lots</th><th>Entry</th><th>Exit</th><th>Result</th><th>R</th><th>Why</th><th>Bars</th></tr></thead><tbody>
                  {[...sim.closed].reverse().slice(0, 100).map((t) => <tr key={t.id}><td>{t.id}</td><td className={t.side === "long" ? "up" : "down"}>{t.side === "long" ? "BUY" : "SELL"}</td><td>{t.lots}</td><td>{fmtPrice(t.entry, spec)}</td><td>{fmtPrice(t.exit, spec)}</td><td className={t.pnl >= 0 ? "up" : "down"}>{fmtSigned(t.pnl)}</td><td className={t.r >= 0 ? "up" : "down"}>{t.r >= 0 ? "+" : ""}{t.r.toFixed(2)}</td><td>{t.reason}</td><td>{t.bars ?? "—"}</td></tr>)}
                </tbody></table>))}
            </div>}
          </div>
        </div>

        <aside className="tm-side">
          <div className="tm-side-body">
            <div className="tm-ticket">
              <div className="tm-seg">{["market", "limit", "stop"].map((t) => <button key={t} className={otype === t ? "on" : ""} onClick={() => setOtype(t)}>{t[0].toUpperCase() + t.slice(1)}</button>)}</div>
              <div className="tm-sides">
                <button className={`buy ${long ? "on" : ""}`} onClick={() => pickSide("long")}><small>BUY</small><b>{bar ? fmtPrice(bar.close + sim.spread, spec) : "—"}</b></button>
                <button className={`sell ${!long ? "on" : ""}`} onClick={() => pickSide("short")}><small>SELL</small><b>{bar ? fmtPrice(bar.close, spec) : "—"}</b></button>
              </div>
              {otype !== "market" && <label className="tm-field"><span>{long ? "Buy" : "Sell"} {otype} price</span><input type="number" step={spec.tick_size} value={price} onChange={(e) => setPrice(e.target.value)} /></label>}
              <label className="tm-field"><span>Stop loss <em>(required)</em></span><input type="number" step={spec.tick_size} value={sl} onChange={(e) => setSl(e.target.value)} /></label>
              <label className="tm-field"><span>Take profit</span><input type="number" step={spec.tick_size} value={tp} onChange={(e) => setTp(e.target.value)} /></label>
              <div className="tm-two">
                <label className="tm-field"><span>Risk per trade %</span><input type="number" step="0.1" value={riskPct} onChange={(e) => { setRiskPct(e.target.value); save("rp_risk", Number(e.target.value)); setLotsIn(""); }} />
                  <div className="tm-chips">{[0.25, 0.5, 1, 2].map((v) => <button type="button" key={v} className={Number(riskPct) === v ? "on" : ""} onClick={() => { setRiskPct(String(v)); save("rp_risk", v); setLotsIn(""); }}>{v}%</button>)}</div></label>
                <label className="tm-field"><span>Lots {lotsIn === "" ? "(auto from risk %)" : "(manual)"}{lotsIn !== "" && <button type="button" className="tm-linkbtn" onClick={() => setLotsIn("")}> reset</button>}</span><input type="number" step={spec.volume_step} value={lotsIn !== "" ? lotsIn : calc ? calc.auto : ""} onChange={(e) => setLotsIn(e.target.value)} /></label>
              </div>
              <div className="tm-calc">
                <div><span>Risk</span><b>{calc ? `${fmtMoney(calc.risk)} · ${calc.riskPct.toFixed(2)}%` : "—"}</b></div>
                <div><span>Reward : Risk</span><b>{calc?.rr != null ? calc.rr.toFixed(2) : "—"}</b></div>
                <div><span>Entry</span><b>{isNaN(entry) ? "—" : fmtPrice(entry, spec)}</b></div>
              </div>
              <button className={`tm-place ${long ? "buy" : "sell"}`} disabled={!ready || !calc} onClick={place}>{long ? "BUY" : "SELL"} {otype === "market" ? "at market" : otype}</button>
              <p className="tm-hint">Click BUY or SELL to drop a stop and target, then drag the dashed lines. The lot size follows the stop automatically. Market orders fill at the last close (buys pay the spread). If a bar touches both stop and target, the stop counts first.</p>
            </div>

            <div className="rp-stats">
              <h5>Session</h5>
              <div><span>Balance</span><b>{fmtMoney(sim.balance)}</b></div>
              <div><span>Equity</span><b className={eq >= sim.balance ? "up" : "down"}>{fmtMoney(eq)}</b></div>
              <div><span>Trades</span><b>{st.trades}{st.trades ? ` · ${(st.winRate * 100).toFixed(0)}% win` : ""}</b></div>
              <div><span>Avg R / total R</span><b>{st.avgR == null ? "—" : `${st.avgR.toFixed(2)} / ${st.totalR.toFixed(1)}`}</b></div>
              <div><span>Profit factor</span><b>{st.pf == null ? "—" : st.pf === Infinity ? "∞" : st.pf.toFixed(2)}</b></div>
              <div><span>Max drawdown</span><b>{st.trades ? `${fmtMoney(st.maxDD)} · ${(st.ddPct * 100).toFixed(1)}%` : "—"}</b></div>
              {sim.positions.length > 0 && <button className="rp-btn" style={{ marginTop: 8, width: "100%" }} onClick={A.closeAll}>Close all at market</button>}
              <h5 style={{ marginTop: 14 }}>Practice account</h5>
              <label className="tm-field"><span>Starting balance ($), applies on Restart</span><input type="number" value={balanceIn} onChange={(e) => { setBalanceIn(e.target.value); save("rp_balance", Number(e.target.value)); }} /></label>
              <label className="tm-field"><span>Spread in points, applies on Restart</span><input type="number" value={spreadPts} onChange={(e) => { setSpreadPts(e.target.value); save("rp_spread", Number(e.target.value)); }} /></label>
              <p className="tm-hint">Candles are your stored MT5 history ({all.length ? `${all.length} ${TF_LABEL[tf]} bars` : "none loaded"}). Practice trades stay in this browser tab and never touch your Journal, your guardrails or MT5.</p>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
