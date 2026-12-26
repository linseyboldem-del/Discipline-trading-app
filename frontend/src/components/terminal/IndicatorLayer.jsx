import { useEffect, useRef, useState } from "react";
import { LineStyle } from "lightweight-charts";
import { computeSlot } from "../../lib/indicators";

// Draws the active indicator slots on the chart: line series, price levels, markers and shaded zones.
export default function IndicatorLayer({ chart, series, barsRef, slots }) {
  const [res, setRes] = useState([]);
  const lineRefs = useRef(new Map());
  const levelRefs = useRef([]);
  const sigRef = useRef("");
  const svgRef = useRef(null);
  const zonesRef = useRef([]);
  const segsRef = useRef([]);

  // recompute when bars or settings change (cheap: a few hundred bars)
  useEffect(() => {
    const run = () => {
      const bars = barsRef.current || [];
      const last = bars[bars.length - 1];
      const sig = JSON.stringify(slots) + "|" + bars.length + "|" + (last ? last.time + ":" + last.close : "");
      if (sig === sigRef.current) return;
      sigRef.current = sig;
      setRes(slots.map((s) => computeSlot(s, bars)));
    };
    run();
    const t = setInterval(run, 1500);
    return () => clearInterval(t);
  }, [slots, barsRef]);

  useEffect(() => {
    if (!chart || !series) return;
    // lines
    const want = new Set();
    res.forEach((r, i) => r.lines.forEach((ln) => {
      const key = `${i}:${ln.key}`; want.add(key);
      let s = lineRefs.current.get(key);
      const opts = { color: ln.color, lineWidth: ln.width || 1, lineStyle: ln.style === 2 ? LineStyle.Dashed : LineStyle.Solid, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
      if (ln.scale) opts.priceScaleId = ln.scale;
      if (!s) {
        s = chart.addLineSeries(opts); lineRefs.current.set(key, s);
        if (ln.scale) chart.priceScale(ln.scale).applyOptions({ scaleMargins: { top: 0.78, bottom: 0.02 }, borderVisible: false });
      } else s.applyOptions(opts);
      s.setData(ln.data);
    }));
    for (const [k, s] of [...lineRefs.current]) if (!want.has(k)) { try { chart.removeSeries(s); } catch { /* gone */ } lineRefs.current.delete(k); }
    // levels
    levelRefs.current.forEach((l) => { try { series.removePriceLine(l); } catch { /* gone */ } });
    levelRefs.current = res.flatMap((r) => r.levels).map((l) => series.createPriceLine({ price: l.price, color: l.color, lineWidth: 1, lineStyle: l.style === 1 ? LineStyle.Solid : LineStyle.Dashed, axisLabelVisible: true, title: l.title }));
    // markers
    try { series.setMarkers(res.flatMap((r) => r.markers).map(({ time, position, shape, color, text }) => ({ time, position, shape, color, text })).sort((a, b) => a.time - b.time)); } catch { /* ignore */ }
    zonesRef.current = res.flatMap((r) => r.zones);
    segsRef.current = res.flatMap((r) => r.segments || []);
  }, [res, chart, series]);

  useEffect(() => () => {
    for (const s of lineRefs.current.values()) { try { chart.removeSeries(s); } catch { /* chart gone */ } }
    lineRefs.current.clear();
    levelRefs.current.forEach((l) => { try { series.removePriceLine(l); } catch { /* gone */ } });
    try { series.setMarkers([]); } catch { /* gone */ }
  }, [chart, series]);

  // zones follow the chart as you scroll and zoom
  const [, tick] = useState(0);
  useEffect(() => {
    let raf, last = "";
    const loop = () => {
      const w = chart.timeScale().width?.() ?? 0;
      const sig = segsRef.current.map((z) => series.priceToCoordinate(z.price)).join(",") + "#" + zonesRef.current.map((z) => [chart.timeScale().timeToCoordinate(z.t1), series.priceToCoordinate(z.top), series.priceToCoordinate(z.bottom)].join(",")).join("|") + "|" + w;
      if (sig !== last) { last = sig; tick((n) => n + 1); }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [chart, series]);

  const ts = chart.timeScale(), width = ts.width?.() ?? 0;
  const rects = zonesRef.current.map((z, i) => {
    const y1 = series.priceToCoordinate(z.top), y2 = series.priceToCoordinate(z.bottom);
    let x1 = ts.timeToCoordinate(z.t1);
    if (y1 == null || y2 == null) return null;
    if (x1 == null) x1 = z.t1 < (ts.getVisibleRange()?.from ?? 0) ? 0 : null;
    if (x1 == null) return null;
    let x2 = z.t2 == null ? width : ts.timeToCoordinate(z.t2);
    if (x2 == null) x2 = z.t2 < (ts.getVisibleRange()?.from ?? 0) ? null : width;
    if (x2 == null || x2 <= x1) return null;
    return <g key={i}><rect x={x1} y={Math.min(y1, y2)} width={x2 - x1} height={Math.max(Math.abs(y2 - y1), 1)} fill={z.color} fillOpacity="0.16" stroke={z.color} strokeOpacity="0.55" strokeWidth="1" />
      {z.label && <text x={x1 + 4} y={Math.min(y1, y2) + 11} fontSize="10" fill={z.color} fillOpacity="0.9">{z.label}</text>}</g>;
  });
  const vis = ts.getVisibleRange?.();
  const lines = segsRef.current.map((sg, i) => {
    const y = series.priceToCoordinate(sg.price); if (y == null) return null;
    let x1 = sg.t1 == null ? 0 : ts.timeToCoordinate(sg.t1);
    if (x1 == null) x1 = vis && sg.t1 < vis.from ? 0 : null;
    if (x1 == null) return null;
    let x2 = sg.t2 == null ? width : ts.timeToCoordinate(sg.t2);
    if (x2 == null) x2 = vis && sg.t2 < vis.from ? null : width;
    if (x2 == null || x2 < x1) return null;
    const dash = sg.style === 2 ? "6 4" : sg.style === 3 ? "2 3" : undefined;
    const lab = sg.text ? (sg.left ? <text x={Math.max(x1, 0) + 4} y={y - 3} fontSize="10" fill={sg.color} fillOpacity={sg.opacity ?? 1}>{sg.text}</text> : <text x={x2 - 4} y={y - 3} fontSize="10" textAnchor="end" fill={sg.color} fillOpacity={sg.opacity ?? 1}>{sg.text}</text>) : null;
    return <g key={"s" + i}><line x1={x1} x2={x2} y1={y} y2={y} stroke={sg.color} strokeWidth={sg.width || 1} strokeDasharray={dash} strokeOpacity={sg.opacity ?? 1} />{lab}</g>;
  });
  return <svg ref={svgRef} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 3 }}>{rects}{lines}</svg>;
}
