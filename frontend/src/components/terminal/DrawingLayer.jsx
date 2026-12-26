import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { MousePointer2, TrendingUp, ArrowUpRight, Minus, Square, Magnet, Trash2, Eraser } from "lucide-react";

// TradingView-style drawing tools on top of a lightweight-charts chart.
// Drawings are stored as {time, price} anchors, so they stay attached to the market
// when you scroll or zoom. They are saved per instrument in this browser.

const TOOLS = [
  { id: "cursor", label: "Cursor / select", Icon: MousePointer2 },
  { id: "trend", label: "Trend line", Icon: TrendingUp, pts: 2 },
  { id: "ray", label: "Ray", Icon: ArrowUpRight, pts: 2 },
  { id: "hline", label: "Horizontal line", Icon: Minus, pts: 1 },
  { id: "rect", label: "Rectangle", Icon: Square, pts: 2 },
  { id: "fib", label: "Fib retracement", text: "Fib", pts: 2 },
  { id: "long", label: "Long position (entry / stop / target)", text: "Long", pts: 2, pos: true },
  { id: "short", label: "Short position (entry / stop / target)", text: "Short", pts: 2, pos: true },
];
const COLORS = ["#f5a623", "#4da3ff", "#e6e9f0", "#3fb37a", "#ef5350", "#b388ff"];
const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

const uid = () => Math.random().toString(36).slice(2, 10);
const load = (pair) => { try { return JSON.parse(localStorage.getItem(`term_draw_${pair}`)) || []; } catch { return []; } };

// long/short position tool: pts[0] = entry, pts[1] = target (right edge), pts[2] = stop (price only)
function normalizePos(shape) {
  const [e, tp] = shape.pts;
  const dist = Math.abs(tp.p - e.p) || 1e-9;
  const up = shape.type === "long";
  const target = { t: tp.t, p: e.p + (up ? 1 : -1) * dist };
  const stop = shape.pts[2] ? shape.pts[2] : { t: e.t, p: e.p - (up ? 1 : -1) * dist / 2 };
  return { ...shape, pts: [e, target, stop] };
}

export default function DrawingLayer({ chart, series, barsRef, tfSec, pair, digits, onUseInOrder }) {
  const [tool, setTool] = useState("cursor");
  const [color, setColor] = useState(COLORS[0]);
  const [magnet, setMagnet] = useState(true);
  const [items, setItems] = useState(() => load(pair));
  const [sel, setSel] = useState(null);
  const [draft, setDraft] = useState(null); // shape being drawn
  const [, force] = useState(0);
  const svgRef = useRef(null);
  const sigRef = useRef("");
  const dragRef = useRef(null);
  const live = useRef({});
  live.current = { tool, color, magnet, items, draft, sel };

  useEffect(() => { setItems(load(pair)); setSel(null); setDraft(null); }, [pair]);
  useEffect(() => { try { localStorage.setItem(`term_draw_${pair}`, JSON.stringify(items)); } catch { /* ignore */ } }, [items, pair]);

  // ---- time/price <-> screen ------------------------------------------------
  const conv = useMemo(() => {
    const bars = () => barsRef.current || [];
    const toLogical = (t) => {
      const b = bars(); const n = b.length; if (!n) return null;
      if (t <= b[0].time) return (t - b[0].time) / tfSec;
      if (t >= b[n - 1].time) return n - 1 + (t - b[n - 1].time) / tfSec;
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (b[mid].time <= t) lo = mid; else hi = mid; }
      return lo + (t - b[lo].time) / (b[hi].time - b[lo].time);
    };
    const toTime = (l) => {
      const b = bars(); const n = b.length; if (!n) return null;
      if (l <= 0) return b[0].time + l * tfSec;
      if (l >= n - 1) return b[n - 1].time + (l - (n - 1)) * tfSec;
      const i = Math.floor(l);
      return b[i].time + (l - i) * (b[i + 1].time - b[i].time);
    };
    return {
      x: (t) => { const l = toLogical(t); return l == null ? null : chart.timeScale().logicalToCoordinate(l); },
      t: (x) => { const l = chart.timeScale().coordinateToLogical(x); return l == null ? null : toTime(l); },
      y: (p) => series.priceToCoordinate(p),
      p: (y) => series.coordinateToPrice(y),
      toLogical,
    };
  }, [chart, series, barsRef, tfSec]);

  // keep overlay glued to the chart while it pans, zooms or autoscales
  useEffect(() => {
    let raf;
    const tickFn = () => {
      const all = [...live.current.items, ...(live.current.draft ? [live.current.draft] : [])];
      const sig = all.map((d) => d.pts.map((p) => `${conv.x(p.t)},${conv.y(p.p)}`).join("|")).join(";") + `#${chart.priceScale("right").width()}`;
      if (sig !== sigRef.current) { sigRef.current = sig; force((n) => n + 1); }
      raf = requestAnimationFrame(tickFn);
    };
    raf = requestAnimationFrame(tickFn);
    return () => cancelAnimationFrame(raf);
  }, [conv, chart]);

  const plotW = () => Math.max(0, (svgRef.current?.clientWidth || 0) - chart.priceScale("right").width());
  const fmt = (p) => Number(p).toFixed(digits);

  // ---- pointer helpers -----------------------------------------------------
  function localPoint(e) {
    const r = svgRef.current.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function anchorFromXY(x, y) {
    let price = conv.p(y);
    const time = conv.t(x);
    if (price == null || time == null) return null;
    if (live.current.magnet) {
      const bars = barsRef.current || [];
      const l = conv.toLogical(time);
      const b = bars[Math.round(l)];
      if (b) {
        let best = null;
        for (const v of [b.open, b.high, b.low, b.close]) {
          const d = Math.abs((conv.y(v) ?? 1e9) - y);
          if (d < 12 && (!best || d < best.d)) best = { v, d };
        }
        if (best) price = best.v;
      }
    }
    return { t: time, p: price };
  }

  // ---- drawing ---------------------------------------------------------------
  const finish = useCallback((raw) => {
    const shape = raw.type === "long" || raw.type === "short" ? normalizePos(raw) : raw;
    setItems((it) => [...it, shape]);
    setSel(shape.id);
    setDraft(null);
    setTool("cursor");
  }, []);

  function onOverlayDown(e) {
    if (live.current.tool === "cursor") return;
    const pt = localPoint(e);
    if (pt.x > plotW()) return;
    const a = anchorFromXY(pt.x, pt.y);
    if (!a) return;
    const def = TOOLS.find((t) => t.id === live.current.tool);
    e.preventDefault();
    e.stopPropagation();
    const d = live.current.draft;
    if (def.pts === 1) { finish({ id: uid(), type: def.id, color: live.current.color, pts: [a] }); return; }
    if (!d) { setDraft({ id: uid(), type: def.id, color: live.current.color, pts: [a, a], downX: pt.x, downY: pt.y, dragged: false }); return; }
    if (e.shiftKey && (d.type === "trend" || d.type === "ray")) a.p = d.pts[0].p;
    finish({ ...d, pts: [d.pts[0], a], downX: undefined, downY: undefined, dragged: undefined });
  }
  function onOverlayMove(e) {
    const d = live.current.draft;
    if (!d) return;
    const pt = localPoint(e);
    const a = anchorFromXY(Math.min(pt.x, plotW()), pt.y);
    if (!a) return;
    if (e.shiftKey && (d.type === "trend" || d.type === "ray")) a.p = d.pts[0].p;
    const moved = d.dragged || Math.hypot(pt.x - d.downX, pt.y - d.downY) > 5;
    setDraft({ ...d, pts: [d.pts[0], a], dragged: moved });
  }
  function onOverlayUp(e) {
    const d = live.current.draft;
    if (!d || !d.dragged) return; // click-click mode: wait for the second click
    const pt = localPoint(e);
    const a = anchorFromXY(Math.min(pt.x, plotW()), pt.y) || d.pts[1];
    if (e.shiftKey && (d.type === "trend" || d.type === "ray")) a.p = d.pts[0].p;
    finish({ id: d.id, type: d.type, color: d.color, pts: [d.pts[0], a] });
  }

  // ---- select / move existing shapes ------------------------------------------
  function startDrag(e, id, which) {
    e.stopPropagation();
    e.preventDefault();
    setSel(id);
    const pt = localPoint(e);
    const shape = live.current.items.find((s) => s.id === id);
    dragRef.current = { id, which, start: pt, orig: shape.pts.map((p) => ({ ...p })) };
    window.addEventListener("pointermove", onDragMove);
    window.addEventListener("pointerup", onDragEnd);
  }
  function onDragMove(e) {
    const d = dragRef.current; if (!d) return;
    const pt = localPoint(e);
    setItems((its) => its.map((s) => {
      if (s.id !== d.id) return s;
      if (d.which === "body") {
        const t0 = conv.t(d.start.x), p0 = conv.p(d.start.y), t1 = conv.t(pt.x), p1 = conv.p(pt.y);
        if (t0 == null || t1 == null || p0 == null || p1 == null) return s;
        return { ...s, pts: d.orig.map((q) => ({ t: q.t + (t1 - t0), p: q.p + (p1 - p0) })) };
      }
      const a = anchorFromXY(Math.min(pt.x, plotW()), pt.y);
      if (!a) return s;
      if (s.type === "long" || s.type === "short") {
        if (d.which === 2) return { ...s, pts: s.pts.map((q, i) => (i === 2 ? { t: q.t, p: a.p } : q)) };
        if (d.which === 1) return { ...s, pts: s.pts.map((q, i) => (i === 1 ? { t: a.t, p: a.p } : q)) };
      }
      if (e.shiftKey && (s.type === "trend" || s.type === "ray")) a.p = s.pts[d.which === 0 ? 1 : 0].p;
      return { ...s, pts: s.pts.map((q, i) => (i === d.which ? a : q)) };
    }));
  }
  function onDragEnd() {
    dragRef.current = null;
    window.removeEventListener("pointermove", onDragMove);
    window.removeEventListener("pointerup", onDragEnd);
  }

  // keyboard: Delete removes the selected drawing, Esc cancels
  useEffect(() => {
    const onKey = (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
      if ((e.key === "Delete" || e.key === "Backspace") && live.current.sel) {
        setItems((its) => its.filter((s) => s.id !== live.current.sel)); setSel(null);
      } else if (e.key === "Escape") { setDraft(null); setSel(null); setTool("cursor"); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // recolor selection when a swatch is picked
  function pickColor(c) {
    setColor(c);
    if (sel) setItems((its) => its.map((s) => (s.id === sel ? { ...s, color: c } : s)));
  }

  // ---- render shapes ---------------------------------------------------------
  const W = svgRef.current?.clientWidth || 0;
  const PW = plotW();
  const shapes = [...items, ...(draft ? [draft.type === "long" || draft.type === "short" ? normalizePos(draft) : draft] : [])];

  function renderShape(s) {
    const xy = s.pts.map((p) => ({ x: conv.x(p.t), y: conv.y(p.p) }));
    if (xy.some((q) => q.x == null || q.y == null)) return null;
    if (s.type === "long" || s.type === "short") {
      if (s.pts.length < 3) return null;
      const isSelP = sel === s.id && s !== draft;
      const [E, T, S] = s.pts, x0 = xy[0].x, x1 = Math.max(xy[1].x, x0 + 20);
      const yE = xy[0].y, yT = xy[1].y, yS = xy[2].y;
      const reward = Math.abs(T.p - E.p), risk = Math.abs(E.p - S.p) || 1e-9;
      const hitP = { fill: "transparent", style: { pointerEvents: tool === "cursor" ? "all" : "none", cursor: "move" }, onPointerDown: (e) => startDrag(e, s.id, "body") };
      const lbl = { fontSize: 11, fill: "#fff" };
      return <g key={s.id}>
        <rect x={x0} y={Math.min(yE, yT)} width={x1 - x0} height={Math.abs(yT - yE)} fill="#3fb37a" fillOpacity={0.22} stroke="#3fb37a" strokeOpacity={isSelP ? 1 : 0.6} />
        <rect x={x0} y={Math.min(yE, yS)} width={x1 - x0} height={Math.abs(yS - yE)} fill="#ef5350" fillOpacity={0.22} stroke="#ef5350" strokeOpacity={isSelP ? 1 : 0.6} />
        <line x1={x0} x2={x1} y1={yE} y2={yE} stroke="#d5d9e2" strokeWidth={1.5} />
        <rect x={x0} y={Math.min(yE, yS, yT)} width={x1 - x0} height={Math.abs(Math.max(yE, yS, yT) - Math.min(yE, yS, yT))} {...hitP} />
        <text x={x0 + 6} y={yT + (yT < yE ? 14 : -5)} {...lbl}>Target {fmt(T.p)}  (+{fmt(reward)})</text>
        <text x={x0 + 6} y={yS + (yS > yE ? -5 : 14)} {...lbl}>Stop {fmt(S.p)}  (-{fmt(risk)})</text>
        <text x={x0 + 6} y={yE - 5} {...lbl} fontWeight="600">{s.type === "long" ? "LONG" : "SHORT"} · {fmt(E.p)} · R:R {(reward / risk).toFixed(2)}</text>
        {isSelP && <>
          <circle cx={x0} cy={yE} r={5} fill="#0d1017" stroke="#d5d9e2" strokeWidth={2} style={{ pointerEvents: "all", cursor: "move" }} onPointerDown={(e) => startDrag(e, s.id, "body")} />
          <circle cx={x1} cy={yT} r={5} fill="#0d1017" stroke="#3fb37a" strokeWidth={2} style={{ pointerEvents: "all", cursor: "nwse-resize" }} onPointerDown={(e) => startDrag(e, s.id, 1)} />
          <circle cx={x1} cy={yS} r={5} fill="#0d1017" stroke="#ef5350" strokeWidth={2} style={{ pointerEvents: "all", cursor: "ns-resize" }} onPointerDown={(e) => startDrag(e, s.id, 2)} />
        </>}
      </g>;
    }
    const isSel = sel === s.id && s !== draft;
    const hit = { stroke: "transparent", strokeWidth: 14, style: { pointerEvents: tool === "cursor" ? "stroke" : "none", cursor: "move" }, onPointerDown: (e) => startDrag(e, s.id, "body") };
    const common = { stroke: s.color, strokeWidth: isSel ? 2.5 : 1.6, fill: "none" };
    const handles = isSel && s.pts.map((_, i) => (
      <circle key={i} cx={xy[i].x} cy={xy[i].y} r={5} fill="#0d1017" stroke={s.color} strokeWidth={2}
        style={{ pointerEvents: "all", cursor: "grab" }} onPointerDown={(e) => startDrag(e, s.id, i)} />
    ));
    if (s.type === "hline") {
      return <g key={s.id}>
        <line x1={0} x2={PW} y1={xy[0].y} y2={xy[0].y} {...common} strokeDasharray="0" />
        <line x1={0} x2={PW} y1={xy[0].y} y2={xy[0].y} {...hit} />
        <text x={PW - 6} y={xy[0].y - 4} textAnchor="end" fill={s.color} fontSize="11">{fmt(s.pts[0].p)}</text>
        {isSel && <circle cx={PW - 40} cy={xy[0].y} r={5} fill="#0d1017" stroke={s.color} strokeWidth={2} style={{ pointerEvents: "all", cursor: "ns-resize" }} onPointerDown={(e) => startDrag(e, s.id, 0)} />}
      </g>;
    }
    if (s.type === "trend" || s.type === "ray") {
      let { x: x1, y: y1 } = xy[0]; let { x: x2, y: y2 } = xy[1];
      if (s.type === "ray" && x2 !== x1) { const k = (y2 - y1) / (x2 - x1); const xe = PW + 5; if (x2 > x1) { y2 = y1 + k * (xe - x1); x2 = xe; } else { y2 = y1 + k * (-5 - x1); x2 = -5; } }
      return <g key={s.id}><line x1={x1} y1={y1} x2={x2} y2={y2} {...common} /><line x1={x1} y1={y1} x2={x2} y2={y2} {...hit} />{handles}</g>;
    }
    if (s.type === "rect") {
      const x = Math.min(xy[0].x, xy[1].x), y = Math.min(xy[0].y, xy[1].y), w = Math.abs(xy[1].x - xy[0].x), h = Math.abs(xy[1].y - xy[0].y);
      return <g key={s.id}>
        <rect x={x} y={y} width={w} height={h} {...common} fill={s.color} fillOpacity={0.12} />
        <rect x={x} y={y} width={w} height={h} fill="none" {...hit} />
        {handles}</g>;
    }
    if (s.type === "fib") {
      const [a, b] = s.pts; const xl = Math.min(xy[0].x, xy[1].x), xr = Math.max(xy[0].x, xy[1].x);
      return <g key={s.id}>
        {FIB.map((lv) => {
          const price = b.p + (a.p - b.p) * lv; const y = conv.y(price); if (y == null) return null;
          return <g key={lv}>
            <line x1={xl} x2={xr} y1={y} y2={y} stroke={s.color} strokeWidth={lv === 0 || lv === 1 ? 1.6 : 1} strokeOpacity={0.9} />
            <line x1={xl} x2={xr} y1={y} y2={y} {...hit} />
            <text x={xl + 4} y={y - 3} fill={s.color} fontSize="10.5">{lv} ({fmt(price)})</text>
          </g>;
        })}
        <line x1={xy[0].x} y1={xy[0].y} x2={xy[1].x} y2={xy[1].y} stroke={s.color} strokeOpacity={0.5} strokeDasharray="4 4" />
        {handles}</g>;
    }
    return null;
  }

  const selPos = items.find((i) => i.id === sel && (i.type === "long" || i.type === "short"));
  const drawing = tool !== "cursor";
  return (
    <>
      <svg ref={svgRef} className="tm-draw" style={{ pointerEvents: drawing ? "auto" : "none", cursor: drawing ? "crosshair" : "default" }}
        onPointerDown={onOverlayDown} onPointerMove={onOverlayMove} onPointerUp={onOverlayUp}>
        <defs><clipPath id={`clip-${pair}`}><rect x="0" y="0" width={Math.max(PW, 0)} height="100%" /></clipPath></defs>
        <g clipPath={`url(#clip-${pair})`}>{shapes.map(renderShape)}</g>
        {drawing && <rect x="0" y="0" width={W} height="100%" fill="transparent" />}
      </svg>

      <div className="tm-tools">
        {TOOLS.map(({ id, label, Icon, text }) => (
          <button key={id} className={tool === id ? "on" : ""} title={label} onClick={() => { setTool(id); setDraft(null); }}>
            {Icon ? <Icon size={16} /> : <span className="tm-tooltxt">{text}</span>}
          </button>
        ))}
        <i className="tm-sep" />
        <button title="Send the selected long/short drawing to the order ticket" disabled={!selPos} onClick={() => selPos && onUseInOrder?.({ side: selPos.type, entry: selPos.pts[0].p, tp: selPos.pts[1].p, sl: selPos.pts[2].p })}><span className="tm-tooltxt">→&#8201;Ord</span></button>
        <button className={magnet ? "on" : ""} title="Magnet: snap to candle highs/lows/open/close" onClick={() => setMagnet(!magnet)}><Magnet size={16} /></button>
        <button title="Delete selected drawing (Del)" disabled={!sel} onClick={() => { setItems(items.filter((s) => s.id !== sel)); setSel(null); }}><Trash2 size={16} /></button>
        <button title="Remove all drawings on this chart" disabled={!items.length} onClick={() => window.confirm("Remove all drawings on this chart?") && (setItems([]), setSel(null))}><Eraser size={16} /></button>
        <i className="tm-sep" />
        <div className="tm-swatches">
          {COLORS.map((c) => <button key={c} className={`sw ${color === c ? "on" : ""}`} style={{ background: c }} title="Drawing colour" onClick={() => pickColor(c)} />)}
        </div>
      </div>
    </>
  );
}
