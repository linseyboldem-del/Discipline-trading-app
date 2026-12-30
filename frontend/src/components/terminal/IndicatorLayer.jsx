import { useEffect, useRef, useState } from "react";
import { LineStyle, LineType } from "lightweight-charts";
import { computeSlot } from "../../lib/indicators";

// Draws the active indicator slots on the chart: line series, price levels, markers, shaded zones,
// horizontal segments, text labels, projected paths and a small dashboard panel.
export default function IndicatorLayer({ chart, series, barsRef, slots, htfRef, pair }) {
  const [res, setRes] = useState([]);
  const [dashOpen, setDashOpen] = useState(() => { try { return localStorage.getItem("term_dash_open") !== "0"; } catch { return true; } });
  const flipDash = () => setDashOpen((v) => { try { localStorage.setItem("term_dash_open", v ? "0" : "1"); } catch { /* ignore */ } return !v; });
  const lineRefs = useRef(new Map());
  const levelRefs = useRef([]);
  const sigRef = useRef("");
  const zonesRef = useRef([]);
  const segsRef = useRef([]);
  const textsRef = useRef([]);
  const pathsRef = useRef([]);
  const dotsRef = useRef([]);
  const fillsRef = useRef([]);
  const bandsRef = useRef([]);
  const offsetRef = useRef(null);

  useEffect(() => {
    const run = () => {
      const bars = barsRef.current || [];
      const last = bars[bars.length - 1];
      const hs = htfRef?.current || {};
      const sig = JSON.stringify(slots) + "|" + bars.length + "|" + (last ? last.time + ":" + last.close : "") + "|" + Object.keys(hs).map((k) => k + ":" + hs[k].length).join(",");
      if (sig === sigRef.current) return;
      sigRef.current = sig;
      setRes(slots.map((s) => computeSlot(s, bars, { htf: hs, pair })));
    };
    run();
    const t = setInterval(run, 1500);
    return () => clearInterval(t);
  }, [slots, barsRef, htfRef, pair]);

  useEffect(() => {
    if (!chart || !series) return;
    const want = new Set();
    res.forEach((r, i) => r.lines.forEach((ln) => {
      const key = `${i}:${ln.key}`; want.add(key);
      let s = lineRefs.current.get(key);
      const opts = { color: ln.color, lineWidth: ln.width || 1, lineStyle: ln.style === 2 ? LineStyle.Dashed : LineStyle.Solid, lineType: ln.step ? LineType.WithSteps : LineType.Simple, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
      if (ln.scale) opts.priceScaleId = ln.scale;
      if (!s) {
        s = chart.addLineSeries(opts); lineRefs.current.set(key, s);
        if (ln.scale) chart.priceScale(ln.scale).applyOptions({ scaleMargins: { top: 0.78, bottom: 0.02 }, borderVisible: false });
      } else s.applyOptions(opts);
      s.setData(ln.data);
    }));
    for (const [k, s] of [...lineRefs.current]) if (!want.has(k)) { try { chart.removeSeries(s); } catch { /* gone */ } lineRefs.current.delete(k); }
    levelRefs.current.forEach((l) => { try { series.removePriceLine(l); } catch { /* gone */ } });
    levelRefs.current = res.flatMap((r) => r.levels).map((l) => series.createPriceLine({ price: l.price, color: l.color, lineWidth: 1, lineStyle: l.style === 1 ? LineStyle.Solid : LineStyle.Dashed, axisLabelVisible: true, title: l.title }));
    try { series.__indMarkers = res.flatMap((r) => r.markers).map(({ time, position, shape, color, text }) => ({ time, position, shape, color, text })); if (series.__redrawMarkers) series.__redrawMarkers(); else series.setMarkers(series.__indMarkers.sort((a, b) => a.time - b.time)); } catch { /* ignore */ }
    zonesRef.current = res.flatMap((r) => r.zones);
    segsRef.current = res.flatMap((r) => r.segments || []);
    textsRef.current = res.flatMap((r) => r.texts || []);
    pathsRef.current = res.flatMap((r) => r.paths || []);
    dotsRef.current = res.flatMap((r) => r.dots || []);
    fillsRef.current = res.flatMap((r) => r.fills || []);
    bandsRef.current = res.flatMap((r) => r.vbands || []);
    // leave room on the right for projected paths
    // Only touch rightOffset when it really changes. lightweight-charts snaps the view back to the newest candle on EVERY
    // applyOptions({ rightOffset }), even with the same value, and this effect runs on each live tick, so dragging the chart bounced back.
    try {
      const want = res.some((r) => r.future) ? 55 : 8;
      if (offsetRef.current !== want) { offsetRef.current = want; chart.timeScale().applyOptions({ rightOffset: want }); }
    } catch { /* ignore */ }
  }, [res, chart, series]);

  useEffect(() => () => {
    for (const s of lineRefs.current.values()) { try { chart.removeSeries(s); } catch { /* chart gone */ } }
    lineRefs.current.clear();
    levelRefs.current.forEach((l) => { try { series.removePriceLine(l); } catch { /* gone */ } });
    try { series.__indMarkers = []; if (series.__redrawMarkers) series.__redrawMarkers(); else series.setMarkers([]); } catch { /* gone */ }
  }, [chart, series]);

  // redraw when the chart moves
  const [, tick] = useState(0);
  useEffect(() => {
    let raf, last = "";
    const loop = () => {
      const ts = chart.timeScale(), bars = barsRef.current || [], lt = bars.length ? bars[bars.length - 1].time : 0;
      const sig = [ts.width?.() ?? 0, ts.timeToCoordinate(lt), ts.options?.().barSpacing, ts.getVisibleRange?.()?.from, series.priceToCoordinate(bars.length ? bars[bars.length - 1].close : 0), segsRef.current.length, textsRef.current.length].join("|");
      if (sig !== last) { last = sig; tick((n) => n + 1); }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [chart, series, barsRef]);

  const ts = chart.timeScale(), width = ts.width?.() ?? 0, vis = ts.getVisibleRange?.(), bars = barsRef.current || [];
  const bsp = ts.options?.().barSpacing ?? 6;
  const xLast = bars.length ? ts.timeToCoordinate(bars[bars.length - 1].time) : null;
  const left = vis?.from ?? 0;
  // x of a bar time (t) or of "o bars after the last candle"; undefined start = left edge, undefined end = right edge
  const X = (t, o, edge) => {
    if (o != null) return xLast == null ? null : xLast + o * bsp;
    if (t == null) return edge === "l" ? 0 : width;
    const x = ts.timeToCoordinate(t);
    if (x != null) return x;
    return t < left ? (edge === "l" ? 0 : null) : edge === "l" ? null : width;
  };
  const Y = (p) => series.priceToCoordinate(p);

  const rects = zonesRef.current.map((z, i) => {
    const y1 = Y(z.top), y2 = Y(z.bottom); if (y1 == null || y2 == null) return null;
    const x1 = X(z.t1, z.o1, "l"), x2 = X(z.t2, z.o2, "r"); if (x1 == null || x2 == null || x2 <= x1) return null;
    return <g key={i}><rect x={x1} y={Math.min(y1, y2)} width={x2 - x1} height={Math.max(Math.abs(y2 - y1), 1)} fill={z.color} fillOpacity={z.fill ?? 0.16} stroke={z.color} strokeOpacity={z.stroke ?? 0.55} strokeWidth="1" />
      {z.label && <text x={x1 + 4} y={Math.min(y1, y2) + 11 + (z.ly || 0)} fontSize="10" fill={z.color} fillOpacity="0.95">{z.label}</text>}</g>;
  });
  const lines = segsRef.current.map((sg, i) => {
    const y = Y(sg.price); if (y == null) return null;
    const x1 = X(sg.t1, sg.o1, "l"), x2 = X(sg.t2, sg.o2, "r"); if (x1 == null || x2 == null || x2 < x1) return null;
    const dash = sg.style === 2 ? "6 4" : sg.style === 3 ? "2 3" : undefined, op = sg.opacity ?? 1;
    let lab = null;
    if (sg.text) {
      const tw = sg.text.length * 5.6 + 8;
      lab = sg.chip
        ? <g><rect x={x2 - tw - 2} y={y - 8} width={tw} height={14} rx="3" fill={sg.color} fillOpacity="0.9" /><text x={x2 - 6} y={y + 2.5} fontSize="10" textAnchor="end" fill="#0b1220" fontWeight="600">{sg.text}</text></g>
        : <text x={x2 - 4} y={y - 3} fontSize="10" textAnchor="end" fill={sg.tcol || sg.color} fillOpacity={sg.tcol ? 1 : op}>{sg.text}</text>;
    }
    return <g key={"s" + i}><line x1={x1} x2={x2} y1={y} y2={y} stroke={sg.color} strokeWidth={sg.width || 1} strokeDasharray={dash} strokeOpacity={op} />{lab}</g>;
  });
  const paths = pathsRef.current.map((pa, i) => {
    const pts = pa.pts.map((q) => [X(null, q.o, "r"), Y(q.price)]); if (pts.some((q) => q[0] == null || q[1] == null)) return null;
    return <line key={"p" + i} x1={pts[0][0]} y1={pts[0][1]} x2={pts[1][0]} y2={pts[1][1]} stroke={pa.color} strokeWidth="2" strokeDasharray="6 4" />;
  });
  const dots = dotsRef.current.map((d, i) => { const x = X(null, d.o, "r"), y = Y(d.price); if (x == null || y == null) return null; return <g key={"d" + i}><circle cx={x} cy={y} r="8" fill={d.color} /><text x={x} y={y + 3.5} fontSize="10" textAnchor="middle" fill="#fff" fontWeight="700">{d.text}</text></g>; });
  const texts = textsRef.current.map((tx, i) => {
    const x = tx.o != null ? X(null, tx.o, "r") : ts.timeToCoordinate(tx.time), y = Y(tx.price); if (x == null || y == null || x < -200 || x > width + 200) return null;
    const lines = String(tx.text).split("\n"), fs = tx.fs || 9, lh = fs + 2, mx = Math.max(...lines.map((l) => l.length)), tw = mx * fs * 0.6 + 8, th = lines.length * lh + 3;
    const start = tx.align === "start" || tx.o != null, bx = start ? x : x - tw / 2, by = tx.pos === "below" ? y + 3 : y - 3 - th;
    return <g key={"t" + i}>{tx.bg && <rect x={bx} y={by} width={tw} height={th} rx="3" fill={tx.bg} fillOpacity={tx.bgOp ?? 1} />}
      {lines.map((l, k) => <text key={k} x={bx + 4} y={by + (k + 1) * lh - 1} fontSize={fs} fontWeight={tx.bg ? 600 : 600} fill={tx.color}>{l}</text>)}</g>;
  });
  const vis2 = ts.getVisibleRange?.();
  const bandEls = bandsRef.current.map((bd, i) => { const x1 = X(bd.t1, null, "l"), x2 = X(bd.t2, null, "r"); if (x1 == null || x2 == null || x2 < 0 || x1 > width) return null; return <rect key={"b" + i} x={x1} y={0} width={Math.max(x2 - x1, 1)} height="100%" fill={bd.color} fillOpacity={bd.op ?? 0.06} />; });
  const fillEls = fillsRef.current.map((fl, fi) => {
    if (!vis2) return null; const polys = []; let run = null;
    const flush = () => { if (run && run.top.length > 1) polys.push(run); run = null; };
    for (let k = 0; k < fl.pts.length; k++) {
      const q = fl.pts[k]; if (q.time < vis2.from - 5 * 86400 || q.time > vis2.to + 5 * 86400) { flush(); continue; }
      const x = ts.timeToCoordinate(q.time), ya = Y(q.a), yb = Y(q.b); if (x == null || ya == null || yb == null) { flush(); continue; }
      const up = q.a >= q.b; if (!run || run.up !== up) { flush(); run = { up, top: [], bot: [] }; }
      run.top.push(x + "," + ya); run.bot.push(x + "," + yb);
    }
    flush();
    return <g key={"f" + fi}>{polys.map((r, k) => <polygon key={k} points={r.top.join(" ") + " " + r.bot.slice().reverse().join(" ")} fill={r.up ? fl.up : fl.dn} fillOpacity={fl.op ?? 0.15} />)}</g>;
  });
  const panels = res.map((r) => r.panel).filter(Boolean);
  return (
    <>
      <svg style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 3 }}>{bandEls}{fillEls}{rects}{lines}{paths}{texts}{dots}</svg>
      {panels.map((pn, i) => {
        const off = panels.slice(0, i).reduce((acc, q) => acc + (q.w || 214) + 8, 0);
        return (
          <div key={i} className={"tm-dash" + (pn.kv ? " kv" : "")} style={{ top: 44, right: 78 + off, width: pn.w || 214 }}>
            <div className="tm-dash-h" onClick={flipDash} title="Click to show / hide the dashboard">{pn.title} {dashOpen ? "▾" : "▸"}</div>
            {dashOpen && pn.rows.map((r, k) => <div key={k} className="tm-dash-r"><span>{r[0]}</span><b style={{ color: r[2] }}>{r[1]}</b></div>)}
          </div>
        );
      })}
    </>
  );
}
