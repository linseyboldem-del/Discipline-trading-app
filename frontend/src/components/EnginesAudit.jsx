import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";

const f = (v, d = 2) => (v == null || !isFinite(v) ? "—" : Number(v).toFixed(d));
const tone = (v) => (v > 0 ? "text-good" : v < 0 ? "text-bad" : "text-body");
export const ENGINE_LIST = [
  ["primary", "Primary (sweep, shift, true unicorn)"],
  ["silverbullet", "Silver Bullet (time-boxed FVG)"],
  ["asian", "Asian-range sweep (London open)"],
  ["trendob", "Trend order block retest"],
  ["classic", "Classic (previous engine)"],
];
const KEY = "engine_audit_v1";

// keep only what the pooled table needs, so a full run fits comfortably in localStorage
const compact = (r) => ({ overall: { signals: r.overall.signals, filled: r.overall.filled, missed: r.overall.missed, avgR: r.overall.avgR, totalR: r.overall.totalR }, rs: r.rs || [], from: r.from, to: r.to, coverage: r.coverage ?? 1, truncated: !!r.truncated });

// pool every pair's closed trades so the confidence range reflects ALL trades of an engine, not one pair
function pool(perPair) {
  const ok = Object.values(perPair || {}).filter((x) => x?.overall);
  const rs = ok.flatMap((x) => x.rs || []), n = rs.length;
  const mean = n ? rs.reduce((a, b) => a + b, 0) / n : null;
  const sd = n > 2 ? Math.sqrt(rs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : null;
  const se = sd != null ? sd / Math.sqrt(n) : null, h = se != null ? 1.96 * se : null;
  const wins = rs.filter((x) => x > 0.05), losses = rs.filter((x) => x < -0.05);
  const gw = wins.reduce((a, b) => a + b, 0), gl = Math.abs(losses.reduce((a, b) => a + b, 0));
  const weeks = ok.reduce((a, x) => a + Math.max(0, (new Date(x.to) - new Date(x.from)) / (7 * 864e5)), 0);
  return {
    pairs: ok.length, signals: ok.reduce((a, x) => a + (x.overall.signals || 0), 0), filled: ok.reduce((a, x) => a + (x.overall.filled || 0), 0), n, mean, se, lo: h != null ? mean - h : null, hi: h != null ? mean + h : null,
    total: rs.reduce((a, b) => a + b, 0), winRate: wins.length + losses.length ? (wins.length / (wins.length + losses.length)) * 100 : null, pf: gl > 0 ? gw / gl : null,
    inProfit: ok.filter((x) => x.overall.totalR > 0).length, weeks, cut: ok.filter((x) => x.truncated).length,
  };
}
const verdict = (p) => (p.n < 30 ? "too few trades" : p.lo > 0 ? "edge likely" : p.hi < 0 ? "losing" : "unproven");

export default function EnginesAudit({ pairs, step, minGrade, costAtr, entryFrac, profile }) {
  const sig = JSON.stringify({ step, minGrade, costAtr, entryFrac, profile });
  const [sel, setSel] = useState(ENGINE_LIST.map((e) => e[0]));
  const [res, setRes] = useState({});           // { engine: { pair: compact result | { err } } }
  const [busy, setBusy] = useState(false), [now, setNow] = useState(""), [done, setDone] = useState(0), [total, setTotal] = useState(0);
  const [saved, setSaved] = useState(null);      // settings signature the stored results were produced with
  const stop = useRef(false);

  useEffect(() => { try { const s = JSON.parse(localStorage.getItem(KEY) || "null"); if (s?.res) { setRes(s.res); setSaved(s.sig); } } catch { /* ignore */ } }, []);
  useEffect(() => { try { if (Object.keys(res).length) localStorage.setItem(KEY, JSON.stringify({ sig: saved || sig, res })); } catch { /* storage full: results just stay on screen */ } }, [res, saved, sig]);
  const stale = saved && saved !== sig;         // results on screen were made with other settings

  async function go() {
    stop.current = false; setBusy(true);
    let base = res; if (stale) { base = {}; setRes({}); }
    setSaved(sig);
    const jobs = pairs.flatMap((pair) => sel.map((eng) => [pair, eng])).filter(([pair, eng]) => !base[eng]?.[pair] || base[eng][pair].err);   // pair by pair, so stopping early still leaves every engine on the same pairs
    setTotal(jobs.length); setDone(0);
    let k = 0;
    for (const [pair, eng] of jobs) {
      if (stop.current) break;
      setNow(`${pair} · ${ENGINE_LIST.find((e) => e[0] === eng)?.[1] || eng}`);
      try { const r = await api.backtest(pair, step, minGrade, costAtr, entryFrac, profile, eng); setRes((x) => ({ ...x, [eng]: { ...x[eng], [pair]: compact(r) } })); }
      catch (e) { setRes((x) => ({ ...x, [eng]: { ...x[eng], [pair]: { err: e.message } } })); }
      setDone(++k);
    }
    setBusy(false); setNow("");
  }
  function clear() { setRes({}); setSaved(null); try { localStorage.removeItem(KEY); } catch { /* ignore */ } }

  const rows = useMemo(() => ENGINE_LIST.filter(([k]) => res[k]).map(([k, label]) => ({ k, label, p: pool(res[k]) })).sort((a, b) => (b.p.mean ?? -9) - (a.p.mean ?? -9)), [res]);
  const errs = Object.values(res).reduce((a, m) => a + Object.values(m).filter((x) => x.err).length, 0);
  const cut = rows.reduce((a, r) => a + r.p.cut, 0);
  // is the leader really ahead of the runner-up, or is the gap inside the noise? (approximate: both engines replay the same history)
  const ranked = rows.filter((r) => r.p.n >= 30 && r.p.se != null);
  let lead = null;
  if (ranked.length >= 2) {
    const [a, b] = ranked, z = (a.p.mean - b.p.mean) / Math.sqrt(a.p.se ** 2 + b.p.se ** 2);
    lead = { a, b, z, clear: z >= 1.96 };
  }
  const pairList = [...new Set(Object.values(res).flatMap((m) => Object.keys(m)))];

  return (
    <div className="card space-y-3">
      <div>
        <p className="font-medium">Compare all engines on all my pairs</p>
        <p className="text-xs text-muted">Replays every engine on every pair in your scanner ({pairs.length}) with the Precision, Trading costs, Entry placement and Signal profile chosen above, then pools each engine's trades into one row so the verdict rests on hundreds of trades instead of eight separate small samples. It runs one pair and engine at a time, about 20 to 40 seconds each, so {pairs.length * sel.length} runs take roughly {Math.round((pairs.length * sel.length * 30) / 60)} minutes. Keep this tab open. Results are saved in this browser, and Run continues where it stopped.</p>
      </div>
      <div className="flex gap-3 flex-wrap items-center text-sm">
        {ENGINE_LIST.map(([k, l]) => <label key={k} className="flex items-center gap-1"><input type="checkbox" checked={sel.includes(k)} disabled={busy} onChange={(e) => setSel((s) => (e.target.checked ? [...s, k] : s.filter((x) => x !== k)))} /> {l}</label>)}
      </div>
      <div className="flex gap-3 flex-wrap items-center text-sm">
        {!busy ? <button className="btn-primary" disabled={!pairs.length || !sel.length} onClick={go}>{Object.keys(res).length && !stale ? "Run / continue" : "Run all pairs"}</button> : <button className="btn-secondary" onClick={() => { stop.current = true; }}>Stop</button>}
        {!busy && Object.keys(res).length > 0 && <button className="btn-secondary" onClick={clear}>Clear results</button>}
        {busy && <span className="text-muted">{done} of {total} · running {now}…</span>}
        {stale && !busy && <span className="text-warn">These results used other settings. Run again to replace them.</span>}
      </div>
      {busy && total > 0 && <div className="h-1.5 rounded bg-line overflow-hidden"><div className="h-full bg-gold" style={{ width: `${Math.round((done / total) * 100)}%` }} /></div>}
      {errs > 0 && <p className="text-xs text-bad">{errs} run(s) failed (for example a pair with too little history). They are left out; Run tries them again.</p>}
      {cut > 0 && <p className="text-xs text-warn">{cut} run(s) hit the 40 second server limit and only replayed part of the history, so that engine and pair is under-counted. Set Precision to "Every 2 hours (fast)" and run again for a fair comparison.</p>}
      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="text-xs text-muted"><tr><th className="py-1">Engine (best avg R first)</th><th>Pairs</th><th>Setups</th><th>Per pair per week</th><th>Filled</th><th>Win rate</th><th>Avg R / trade</th><th>Likely avg R (95%)</th><th>Total R</th><th>Profit factor</th><th>Pairs in profit</th><th>Verdict</th></tr></thead>
            <tbody>{rows.map(({ k, label, p }) => (
              <tr key={k} className="border-t border-line">
                <td className="py-1 font-medium">{label}</td><td>{p.pairs}/{pairs.length}</td><td>{p.signals}</td><td>{p.weeks ? f(p.signals / p.weeks) : "—"}</td><td>{p.n}</td><td>{p.winRate == null ? "—" : `${f(p.winRate, 1)}%`}</td>
                <td className={tone(p.mean)}>{f(p.mean, 3)}</td><td className={p.lo > 0 ? "text-good" : p.hi < 0 ? "text-bad" : ""}>{p.lo != null ? `${f(p.lo)} to ${f(p.hi)}` : "—"}</td><td className={tone(p.total)}>{f(p.total)}</td><td>{f(p.pf)}</td><td>{p.inProfit}/{p.pairs}</td>
                <td className={verdict(p) === "edge likely" ? "text-good" : verdict(p) === "losing" ? "text-bad" : "text-muted"}>{verdict(p)}</td>
              </tr>))}</tbody>
          </table>
          {lead ? (
            <p className={`text-sm mt-3 ${lead.clear ? "text-good" : "text-warn"}`}>
              {lead.clear
                ? `${lead.a.label} is clearly ahead of ${lead.b.label}: ${f(lead.a.p.mean - lead.b.p.mean, 3)}R more per trade, too big a gap to be luck (z = ${f(lead.z, 1)}).`
                : `${lead.a.label} leads ${lead.b.label} by ${f(lead.a.p.mean - lead.b.p.mean, 3)}R per trade, but that gap is inside the range luck can produce (z = ${f(lead.z, 1)}; you need about 2). It is the best guess, not a proven winner.`}
              {lead.a.p.lo <= 0 ? " Also, even the leader's likely range still includes zero, so none of the engines has a proven edge yet." : ""}
            </p>
          ) : <p className="text-sm mt-3 text-muted">Engines need at least 30 filled trades each before they can be ranked against each other.</p>}
          <p className="text-xs text-muted mt-2">How to decide: keep the engine with the best <b>Avg R</b> whose likely range stays above zero, and prefer one that is profitable on most pairs ("Pairs in profit") over one carried by a single pair. Engines are tested on the same history, so their results are not fully independent and the gap test is only approximate. Past results do not guarantee future results.</p>
          <details className="mt-3 text-sm"><summary className="cursor-pointer text-muted">Per pair (avg R and filled trades)</summary>
            <table className="w-full text-left mt-2"><thead className="text-xs text-muted"><tr><th className="py-1">Pair</th>{rows.map((r) => <th key={r.k}>{ENGINE_LIST.find((e) => e[0] === r.k)[1].split(" (")[0]}</th>)}</tr></thead>
              <tbody>{pairList.map((pr) => <tr key={pr} className="border-t border-line/50"><td className="py-0.5">{pr}</td>{rows.map((r) => { const x = res[r.k]?.[pr]; return <td key={r.k} className={x?.overall ? tone(x.overall.avgR) : "text-muted"}>{x?.err ? "error" : x?.overall ? `${f(x.overall.avgR)} (${x.overall.filled})` : "—"}</td>; })}</tr>)}</tbody></table>
          </details>
        </div>
      )}
    </div>
  );
}
