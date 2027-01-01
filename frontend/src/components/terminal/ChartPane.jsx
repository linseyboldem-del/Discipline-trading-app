import { useEffect, useRef, useState } from "react";
import { createChart, CrosshairMode, LineStyle } from "lightweight-charts";
import { terminalApi } from "../../lib/terminalApi";
import { pnlFor, exitFill, fmtPrice, snapToTick } from "../../lib/tradeMath";
import DrawingLayer from "./DrawingLayer";
import IndicatorLayer from "./IndicatorLayer";
import IndicatorMenu, { loadSlots } from "./IndicatorMenu";

const TF_SEC = { M5: 300, M15: 900, H1: 3600, H4: 14400, D1: 86400 };

const toBar = (c) => ({
  time: Math.floor(new Date(c.candle_time).getTime() / 1000),
  open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close),
});

// MT5 candle times are in the broker's server clock (XM: UTC+2 winter, UTC+3 summer). The chart shows your own local time.
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const p2 = (n) => String(n).padStart(2, "0");
function athensOffsetSec() {
  try {
    const f = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Athens", hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(new Date());
    const g = (t) => Number(f.find((x) => x.type === t).value);
    return Math.round((Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute")) - Math.floor(Date.now() / 60000) * 60000) / 1000);
  } catch { return 7200; }
}
function makeFormatters(offRef) {
  const local = () => -new Date().getTimezoneOffset() * 60;
  const shifted = (t) => new Date((Number(t) - offRef.current + local()) * 1000);
  return {
    time: (t) => { if (typeof t !== "number") return ""; const d = shifted(t); return `${d.getUTCDate()} ${MON[d.getUTCMonth()]} '${String(d.getUTCFullYear()).slice(2)}  ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`; },
    tick: (t, type) => { if (typeof t !== "number") return ""; const d = shifted(t); return type === 0 ? String(d.getUTCFullYear()) : type === 1 ? MON[d.getUTCMonth()] : type === 2 ? String(d.getUTCDate()) : `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`; },
  };
}

const THEME = {
  bg: "#0a1124", text: "#8b9aba", grid: "#142039", border: "#22304f",
  up: "#26a69a", down: "#ef5350", buy: "#2f9e5b", sell: "#d9534f", pending: "#d6a53a", signal: "#6ea8fe",
};

export default function ChartPane({ pair, timeframe, quote, spec, positions = [], signal, pairSignals = [], histSignal = null, ai = null, draft = null, interactive = false, compact = false, tools = false, onModify, onDraftMove, onAtr, onUseInOrder, onError }) {
  const boxRef = useRef(null);
  const chartRef = useRef(null);
  const serverOffRef = useRef(athensOffsetSec());
  const seriesRef = useRef(null);
  const lastBarRef = useRef(null);
  const linesRef = useRef(new Map()); // key -> { line, drag }
  const dragRef = useRef(null);
  const barsRef = useRef([]);
  const htfRef = useRef({});
  const [slots, setSlots] = useState(loadSlots);
  const [api, setApi] = useState(null); // {chart, series} once created, for the drawing layer
  const latest = useRef({});
  latest.current = { positions, signal, histSignal, pairSignals, ai, quote, spec, onModify, onError, onDraftMove, onAtr, pair, timeframe, draft };

  // ---- create chart once -------------------------------------------------
  useEffect(() => {
    const el = boxRef.current;
    const chart = createChart(el, {
      autoSize: true,
      layout: { background: { color: THEME.bg }, textColor: THEME.text, fontSize: compact ? 10 : 12 },
      grid: { vertLines: { color: THEME.grid }, horzLines: { color: THEME.grid } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: THEME.border, scaleMargins: { top: 0.1, bottom: 0.1 } },
      timeScale: { borderColor: THEME.border, timeVisible: true, secondsVisible: false, rightOffset: 6, tickMarkFormatter: makeFormatters(serverOffRef).tick },
      localization: { timeFormatter: makeFormatters(serverOffRef).time },
      handleScroll: !compact ? true : false,
      handleScale: !compact ? true : false,
    });
    const series = chart.addCandlestickSeries({
      upColor: THEME.up, downColor: THEME.down, wickUpColor: THEME.up, wickDownColor: THEME.down, borderVisible: false,
      priceLineVisible: true,
      // keep SL / TP / pending levels on screen (unless they are absurdly far from price)
      autoscaleInfoProvider: (original) => {
        const res = original();
        if (!res) return res;
        let { minValue, maxValue } = res.priceRange;
        const span = Math.max(maxValue - minValue, 1e-9);
        for (const v of linesRef.current.values()) {
          if (Math.abs(v.price - (minValue + maxValue) / 2) < span * 3) {
            minValue = Math.min(minValue, v.price);
            maxValue = Math.max(maxValue, v.price);
          }
        }
        return { ...res, priceRange: { minValue, maxValue } };
      },
    });
    chartRef.current = chart;
    seriesRef.current = series;
    setApi({ chart, series });
    return () => { chart.remove(); chartRef.current = null; seriesRef.current = null; linesRef.current.clear(); setApi(null); };
  }, [compact]);

  // ---- price precision per instrument (EURUSD needs 5 decimals, indices 1, ...) ----
  useEffect(() => {
    seriesRef.current?.applyOptions({ priceFormat: { type: "price", precision: spec.digits, minMove: spec.tick_size } });
  }, [spec.digits, spec.tick_size, pair]);

  // ---- signal markers: arrow on the exact candle the setup formed, plus entry fill and exit candles ----
  const markersRef = useRef(() => {});
  markersRef.current = () => {
    const series = seriesRef.current, bars = barsRef.current;
    if (!series) return;
    const snap = (ms) => { // newest bar that opened at or before this moment
      const t = Math.floor(ms / 1000); if (!bars.length || t < bars[0].time) return null;
      let lo = 0, hi = bars.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (bars[m].time <= t) lo = m; else hi = m - 1; } return bars[lo].time;
    };
    const out = [];
    for (const s of compact ? [] : latest.current.pairSignals || []) {
      const long = s.direction === "long", lc = s.reasoning?.lifecycle || {}, tag = `${s.grade} ${long ? "BUY" : "SELL"}`;
      const t0 = snap(new Date(s.candle_time).getTime());
      if (t0 != null) out.push({ time: t0, position: long ? "belowBar" : "aboveBar", shape: long ? "arrowUp" : "arrowDown", color: "#6ea8fe", text: `SIGNAL ${tag}` });
      // Replay the plan on the candles actually on screen, so the fill and exit land on the exact candle at any timeframe
      // (this does not depend on when the scanner last ran).
      const pl = s.reasoning?.plan, E = Number(s.entry), SL = Number(s.stop_loss);
      if (pl && t0 != null && E && SL) {
        const tps = [pl.tp1, pl.tp2, pl.tp3].map((x) => (x?.price != null ? Number(x.price) : null));
        const hitE = (b) => (long ? b.low <= E : b.high >= E), hitSL = (b) => (long ? b.low <= SL : b.high >= SL), hitTP = (b, v) => (long ? b.high >= v : b.low <= v);
        const startT = Math.floor(new Date(s.candle_time).getTime() / 1000) + 900; // the signal candle (M15) must close before the limit order exists
        let filled = null, stage = 0, stop = SL;
        for (const b of bars) {
          if (b.time < startT) continue;
          if (!filled) {
            if (hitE(b)) { filled = b.time; out.push({ time: b.time, position: "inBar", shape: "circle", color: "#d6a53a", text: `FILLED ${E}` }); if (hitSL(b)) { out.push({ time: b.time, position: long ? "aboveBar" : "belowBar", shape: "square", color: "#ef5350", text: "SL -1R" }); break; } }
            else if (hitSL(b)) { out.push({ time: b.time, position: long ? "aboveBar" : "belowBar", shape: "square", color: "#8b95a7", text: "NOT FILLED (stop level hit first)" }); break; }
            continue;
          }
          // same rules as the engine: stop first; TP1 moves the stop to breakeven, TP2 moves it to TP1
          const hitStop = long ? b.low <= stop : b.high >= stop;
          if (hitStop) { const lab = stage === 0 ? "STOPPED -1R" : stage === 1 ? "BREAKEVEN STOP" : `STOPPED AT TP${stage}`; out.push({ time: b.time, position: long ? "aboveBar" : "belowBar", shape: "square", color: stage === 0 ? "#ef5350" : "#8b95a7", text: lab }); break; }
          let reached = stage; for (let q = stage; q < 3; q++) { if (tps[q] != null && hitTP(b, tps[q])) reached = q + 1; else break; }
          if (reached > stage) { stage = reached; out.push({ time: b.time, position: long ? "aboveBar" : "belowBar", shape: "square", color: "#26a69a", text: `TP${stage} HIT` }); stop = stage === 1 ? E : tps[stage - 2]; if (stage >= 3 || tps[stage] == null) break; }
        }
      }
    }
    for (const p of compact ? [] : latest.current.positions || []) {
      if (p.status === "open" && p.opened_at) { const tp = snap(new Date(p.opened_at).getTime()); if (tp != null) out.push({ time: tp, position: "inBar", shape: "circle", color: p.direction === "long" || p.side === "buy" ? "#2f9e5b" : "#d9534f", text: `MY ${String(p.side || p.direction || "").toUpperCase()}` }); }
    }
    for (const m of series.__indMarkers || []) out.push(m); // indicator markers share the same series; one owner draws both
    out.sort((a, b) => a.time - b.time);
    try { series.setMarkers(out); } catch { /* ignore */ }
  };
  useEffect(() => { const s = seriesRef.current; if (s) s.__redrawMarkers = () => markersRef.current(); }, [api]);
  const mkKey = JSON.stringify([(pairSignals || []).map((s) => [s.id, s.reasoning?.lifecycle?.state, s.reasoning?.lifecycle?.filledAt, s.reasoning?.lifecycle?.closedAt]), positions.map((p) => [p.id, p.status])]);
  useEffect(() => { markersRef.current(); }, [mkKey, pair, timeframe]);

  // ---- load history on pair/timeframe change, then poll the newest bars ---
  useEffect(() => {
    let alive = true;
    const series = seriesRef.current, chart = chartRef.current;
    if (!series) return;
    series.setData([]);
    lastBarRef.current = null;
    barsRef.current = [];
    const reportAtr = () => {
      const b = barsRef.current, n = 14;
      if (b.length < n + 1 || !latest.current.onAtr) return;
      let sum = 0;
      for (let i = b.length - n; i < b.length; i++) sum += Math.max(b[i].high - b[i].low, Math.abs(b[i].high - b[i - 1].close), Math.abs(b[i].low - b[i - 1].close));
      latest.current.onAtr(sum / n);
    };

    (async () => {
      try {
        const { candles } = await terminalApi.candles(pair, timeframe, compact ? 120 : 3000);
        if (!alive) return;
        const bars = candles.map(toBar).filter((b) => b.time);
        series.setData(bars);
        barsRef.current = bars;
        markersRef.current();
        reportAtr();
        lastBarRef.current = bars[bars.length - 1] || null;
        if (!compact) { // higher-timeframe candles for indicators that need a real HTF trend (1H / 4H / Daily)
          htfRef.current = {};
          for (const [tfn, secs, lim] of [["H1", 3600, 1500], ["H4", 14400, 800], ["D1", 86400, 500]]) {
            if (tfn === timeframe) continue;
            terminalApi.candles(pair, tfn, lim).then((r) => { if (alive) htfRef.current = { ...htfRef.current, [secs]: r.candles.map(toBar).filter((b) => b.time) }; }).catch(() => {});
          }
        }
        if (bars.length) chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, bars.length - (compact ? 60 : 130)), to: bars.length + 6 });
      } catch (e) { latest.current.onError?.(e); }
    })();

    const t = setInterval(async () => {
      try {
        const { candles } = await terminalApi.candles(pair, timeframe, 3);
        if (!alive) return;
        for (const c of candles.map(toBar)) {
          if (lastBarRef.current && c.time < lastBarRef.current.time) continue;
          series.update(c);
          lastBarRef.current = c;
          const arr = barsRef.current;
          if (arr.length && arr[arr.length - 1].time === c.time) arr[arr.length - 1] = c;
          else if (!arr.length || c.time > arr[arr.length - 1].time) arr.push(c);
        }
      } catch { /* transient; next poll retries */ }
    }, compact ? 15000 : 5000);
    return () => { alive = false; clearInterval(t); };
  }, [pair, timeframe, compact]);

  // ---- tick: move the forming candle with the live bid -------------------
  useEffect(() => {
    const last = lastBarRef.current, series = seriesRef.current;
    if (!quote || !last || !series) return;
    // learn the broker's clock offset from a fresh tick (tick.time is in server time) and relabel the time axis in local time
    const tq = Number(quote.time);
    if (tq > 0 && (quote.ageSec ?? 99) < 10) {
      const off = Math.round((tq - Date.now() / 1000) / 1800) * 1800;
      if (off >= 3600 && off <= 14400 && off !== serverOffRef.current && chartRef.current) {
        serverOffRef.current = off;
        const f = makeFormatters(serverOffRef);
        chartRef.current.applyOptions({ localization: { timeFormatter: f.time }, timeScale: { tickMarkFormatter: f.tick } });
      }
    }
    // When a new candle period has started but the bridge has not delivered that candle yet, open it here from the live tick
    // (the real candle replaces it on the next poll) so the chart never sits a candle behind the price.
    const per = TF_SEC[timeframe], qt = Number(quote.time);
    const bucket = per && qt > 0 ? Math.floor(qt / per) * per : 0;
    const arr = barsRef.current;
    if (bucket > last.time) {
      const nb = { time: bucket, open: quote.bid, high: quote.bid, low: quote.bid, close: quote.bid };
      series.update(nb);
      lastBarRef.current = nb;
      arr.push(nb);
      return;
    }
    const bar = { ...last, high: Math.max(last.high, quote.bid), low: Math.min(last.low, quote.bid), close: quote.bid };
    series.update(bar);
    lastBarRef.current = bar;
    if (arr.length && arr[arr.length - 1].time === bar.time) arr[arr.length - 1] = bar;
  }, [quote?.bid]);

  // ---- price lines: positions, pending orders, scanner signal ------------
  function desiredLines() {
    const { positions, signal, histSignal, ai, quote, spec } = latest.current;
    const out = [];
    for (const p of positions) {
      const long = p.direction === "long";
      const lots = Number(p.lots), entry = Number(p.entry_price);
      const side = long ? "BUY" : "SELL";
      if (p.status === "open") {
        const pnl = quote ? pnlFor(p.direction, entry, exitFill(p.direction, quote), lots, spec) : 0;
        out.push({ key: `en:${p.id}`, price: entry, color: pnl >= 0 ? THEME.buy : THEME.sell, style: LineStyle.Solid, width: 2, title: `${side} ${lots}  ${pnl >= 0 ? "+" : "-"}$${Math.abs(pnl).toFixed(2)}` });
      } else {
        out.push({ key: `en:${p.id}`, price: entry, color: THEME.pending, style: LineStyle.Solid, width: 1, title: `${side} ${p.order_type.toUpperCase()} ${lots}` });
      }
      if (p.stop_loss != null) {
        const pnl = pnlFor(p.direction, entry, Number(p.stop_loss), lots, spec);
        out.push({ key: `sl:${p.id}`, price: Number(p.stop_loss), color: THEME.sell, style: LineStyle.Dashed, width: 1, title: `SL ${pnl >= 0 ? "+" : "-"}$${Math.abs(pnl).toFixed(2)}`, drag: { id: p.id, field: "stopLoss" } });
      }
      if (p.take_profit != null) {
        const pnl = pnlFor(p.direction, entry, Number(p.take_profit), lots, spec);
        out.push({ key: `tp:${p.id}`, price: Number(p.take_profit), color: THEME.buy, style: LineStyle.Dashed, width: 1, title: `TP +$${Math.abs(pnl).toFixed(2)}`, drag: { id: p.id, field: "takeProfit" } });
      }
    }
    const dr = latest.current.draft;
    if (dr && !compact) {
      const col = dr.side === "long" ? THEME.buy : THEME.sell;
      if (dr.entry != null && dr.otype !== "market") out.push({ key: "dr:en", price: dr.entry, color: THEME.pending, style: LineStyle.Solid, width: 1, title: `${dr.side === "long" ? "BUY" : "SELL"} ${dr.otype.toUpperCase()}`, drag: { draft: "entry" } });
      if (dr.sl != null) out.push({ key: "dr:sl", price: dr.sl, color: THEME.sell, style: LineStyle.Dashed, width: 2, title: `SL ${dr.slMoney != null ? "-$" + dr.slMoney.toFixed(2) : ""}${dr.lots != null ? " · " + dr.lots + " lots" : ""}${dr.riskPct != null ? " · " + dr.riskPct.toFixed(2) + "%" : ""}`, drag: { draft: "sl" } });
      if (dr.tp != null) out.push({ key: "dr:tp", price: dr.tp, color: THEME.buy, style: LineStyle.Dashed, width: 2, title: `TP ${dr.tpMoney != null ? "+$" + dr.tpMoney.toFixed(2) : ""}${dr.rr != null ? " · " + dr.rr.toFixed(2) + "R" : ""}`, drag: { draft: "tp" } });
      void col;
    }
    if (signal && !compact) {
      const tag = `SIG ${signal.grade}`;
      const pl = signal.reasoning?.plan, side = signal.direction === "long" ? "BUY" : "SELL";
      if (signal.entry != null) out.push({ key: "sg:en", price: Number(signal.entry), color: THEME.signal, style: LineStyle.Solid, width: 2, title: `${tag} ${side} limit entry` });
      if (signal.stop_loss != null) out.push({ key: "sg:sl", price: Number(signal.stop_loss), color: THEME.sell, style: LineStyle.Solid, width: 1, title: `${tag} stop` });
      if (pl?.tp1) {
        for (const [k, t, lab] of [["t1", pl.tp1, "TP1"], ["t2", pl.tp2, "TP2"], ["t3", pl.tp3, "TP3"]]) if (t?.price != null) out.push({ key: `sg:${k}`, price: Number(t.price), color: THEME.buy, style: LineStyle.Dotted, width: 1, title: `${tag} ${lab}${t.rr ? ` ${t.rr}R` : ""}` });
      } else if (signal.take_profit != null) out.push({ key: "sg:tp", price: Number(signal.take_profit), color: THEME.buy, style: LineStyle.Dotted, width: 1, title: `${tag} target` });
    }
    if (!signal && histSignal && !compact) {      // finished signal: same levels, dashed and labelled with how it ended
      const h = histSignal, st = String(h.reasoning?.lifecycle?.state || "closed").replace(/_/g, " "), pl = h.reasoning?.plan, tag = `SIG ${h.grade} ${h.direction === "long" ? "BUY" : "SELL"} (${st})`;
      const dim = (c) => c + "99";
      if (h.entry != null) out.push({ key: "hs:en", price: Number(h.entry), color: dim(THEME.signal), style: LineStyle.Dashed, width: 1, title: `${tag} entry` });
      if (h.stop_loss != null) out.push({ key: "hs:sl", price: Number(h.stop_loss), color: dim(THEME.sell), style: LineStyle.Dashed, width: 1, title: `${tag} stop` });
      for (const [k, t, lab] of [["t1", pl?.tp1, "TP1"], ["t2", pl?.tp2, "TP2"], ["t3", pl?.tp3, "TP3"]]) if (t?.price != null) out.push({ key: `hs:${k}`, price: Number(t.price), color: dim(THEME.buy), style: LineStyle.Dotted, width: 1, title: `${tag} ${lab}` });
    }
    if (ai && !compact) {
      const t = `AI ${ai.verdict === "long" ? "BUY" : "SELL"} ${ai.confidence}%`;
      for (const [k, v, lab] of [["en", ai.entry, "entry"], ["sl", ai.stop_loss, "stop"], ["t1", ai.tp1, "TP1"], ["t2", ai.tp2, "TP2"], ["t3", ai.tp3, "TP3"]])
        if (v != null) out.push({ key: `ai:${k}`, price: Number(v), color: "#b794f6", style: k === "en" ? LineStyle.Solid : LineStyle.LargeDashed, width: 1, title: `${t} ${lab}` });
    }
    return out;
  }

  function syncLines() {
    const series = seriesRef.current;
    if (!series) return;
    const want = desiredLines();
    const keep = new Set(want.map((w) => w.key));
    for (const [k, v] of linesRef.current) {
      if (!keep.has(k)) { series.removePriceLine(v.line); linesRef.current.delete(k); }
    }
    for (const w of want) {
      if (dragRef.current?.key === w.key) continue; // don't fight the user's hand
      const opts = { price: w.price, color: w.color, lineWidth: w.width, lineStyle: w.style, axisLabelVisible: true, title: w.title };
      const cur = linesRef.current.get(w.key);
      if (cur) { cur.line.applyOptions(opts); cur.drag = w.drag; cur.price = w.price; }
      else linesRef.current.set(w.key, { line: series.createPriceLine(opts), drag: w.drag, price: w.price });
    }
  }
  const sig = JSON.stringify([positions.map((p) => [p.id, p.status, p.entry_price, p.stop_loss, p.take_profit, p.lots]), signal?.id, histSignal?.id, histSignal?.reasoning?.lifecycle?.state, ai?.id, draft && [draft.side, draft.otype, draft.entry, draft.sl, draft.tp, draft.slMoney, draft.tpMoney, draft.lots, draft.rr]]);
  useEffect(syncLines, [sig, quote?.bid, quote?.ask, spec?.tick_size, spec?.tick_value, compact]);

  // ---- drag SL/TP lines --------------------------------------------------
  useEffect(() => {
    if (!interactive) return;
    const el = boxRef.current;
    const yOf = (e) => e.clientY - el.getBoundingClientRect().top;
    const nearest = (y) => {
      const series = seriesRef.current;
      let best = null;
      for (const [key, v] of linesRef.current) {
        if (!v.drag) continue;
        const cy = series.priceToCoordinate(v.price);
        if (cy == null) continue;
        const d = Math.abs(cy - y);
        if (d <= 7 && (!best || d < best.d)) best = { key, v, d };
      }
      return best;
    };
    const setNav = (on) => chartRef.current?.applyOptions({ handleScroll: on, handleScale: on });

    const down = (e) => {
      if (e.button !== 0) return;
      const hit = nearest(yOf(e));
      if (!hit) return;
      dragRef.current = { key: hit.key, v: hit.v, startPrice: hit.v.price };
      setNav(false);
      e.stopPropagation();
    };
    const move = (e) => {
      const d = dragRef.current;
      if (!d) { el.style.cursor = nearest(yOf(e)) ? "ns-resize" : ""; return; }
      const raw = seriesRef.current.coordinateToPrice(yOf(e));
      if (raw == null) return;
      const price = snapToTick(raw, latest.current.spec);
      d.v.price = price;
      d.v.line.applyOptions({ price });
      if (d.v.drag.draft) latest.current.onDraftMove?.(d.v.drag.draft, Number(price.toFixed(latest.current.spec.digits)), true);
    };
    const up = async () => {
      const d = dragRef.current;
      if (!d) return;
      dragRef.current = null;
      setNav(true);
      const { onModify, spec, onError, onDraftMove } = latest.current;
      if (Math.abs(d.v.price - d.startPrice) < spec.tick_size / 2) return;
      if (d.v.drag.draft) { onDraftMove?.(d.v.drag.draft, Number(d.v.price.toFixed(spec.digits))); return; }
      try {
        await onModify(d.v.drag.id, { [d.v.drag.field]: Number(d.v.price.toFixed(spec.digits)) });
      } catch (e) {
        onError?.(e);
        d.v.price = d.startPrice;
        syncLines(); // snap back to the server's values
      }
    };
    el.addEventListener("mousedown", down, true);
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      el.removeEventListener("mousedown", down, true);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, [interactive]);

  return (
    <div className="tm-chartwrap">
      <div ref={boxRef} className="tm-chart" data-testid={`chart-${pair}`} title={interactive ? "Drag the dashed SL / TP lines to move them" : undefined} />
      {tools && api && <IndicatorLayer chart={api.chart} series={api.series} barsRef={barsRef} slots={slots} htfRef={htfRef} pair={pair} />}
      {tools && <IndicatorMenu slots={slots} setSlots={setSlots} />}
      {tools && api && <DrawingLayer chart={api.chart} series={api.series} barsRef={barsRef} tfSec={TF_SEC[timeframe] || 900} pair={pair} digits={spec.digits} onUseInOrder={onUseInOrder} />}
    </div>
  );
}