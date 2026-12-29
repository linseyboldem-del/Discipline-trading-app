import { useRef, useState } from "react";
import { api } from "../lib/api";

const f = (v, d = 2) => (v == null ? "—" : Number(v).toFixed(d));
const tone = (v) => (v > 0 ? "text-good" : v < 0 ? "text-bad" : "text-body");
const PROFILES = [["strict", "Strict (today)"], ["balanced", "Balanced"], ["wide", "Wide"]];

// pool every pair's closed trades so the confidence range reflects ALL trades, not one pair
function pool(results) {
  const ok = Object.values(results).filter((x) => x?.overall);
  const rs = ok.flatMap((x) => x.rs || []), n = rs.length;
  const mean = n ? rs.reduce((a, b) => a + b, 0) / n : null;
  const sd = n > 2 ? Math.sqrt(rs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : null;
  const h = sd != null ? 1.96 * sd / Math.sqrt(n) : null;
  const weeks = ok.reduce((a, x) => a + Math.max(0, (new Date(x.to) - new Date(x.from)) / (7 * 864e5)), 0);
  const sum = (k) => ok.reduce((a, x) => a + (x.overall[k] || 0), 0);
  const grade = (g) => ok.reduce((a, x) => a + (x.byGrade?.[g]?.signals || 0), 0);
  return { pairs: ok.length, signals: sum("signals"), filled: sum("filled"), missed: sum("missed"), n, mean, lo: h != null ? mean - h : null, hi: h != null ? mean + h : null, total: rs.reduce((a, b) => a + b, 0), weeks, A: grade("A"), B: grade("B"), C: grade("C") };
}

export default function PairsAudit({ pairs, step, minGrade, costAtr, entryFrac }) {
  const [sel, setSel] = useState(["strict", "balanced"]);
  const [res, setRes] = useState({});       // { profile: { pair: result | {err} } }
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState("");
  const stop = useRef(false);

  async function go() {
    stop.current = false; setBusy(true); setRes({});
    for (const prof of PROFILES.map((p) => p[0]).filter((p) => sel.includes(p))) {
      for (const pair of pairs) {
        if (stop.current) break;
        setNow(`${prof} · ${pair}`);
        try { const r = await api.backtest(pair, step, minGrade, costAtr, entryFrac, prof); setRes((x) => ({ ...x, [prof]: { ...x[prof], [pair]: r } })); }
        catch (e) { setRes((x) => ({ ...x, [prof]: { ...x[prof], [pair]: { err: e.message } } })); }
      }
    }
    setBusy(false); setNow("");
  }
  const shown = PROFILES.filter(([k]) => res[k]);
  return (
    <div className="card space-y-3">
      <div>
        <p className="font-medium">Audit all my scanner pairs</p>
        <p className="text-xs text-muted">Replays the engine on every pair in your scanner ({pairs.length}) with each signal profile and pools the results, so you can see how many more setups a looser profile gives and whether the extra ones still pay. It takes about 20 to 40 seconds per pair per profile. Costs and entry placement follow the settings above.</p>
      </div>
      <div className="flex gap-3 flex-wrap items-center text-sm">
        {PROFILES.map(([k, l]) => <label key={k} className="flex items-center gap-1"><input type="checkbox" checked={sel.includes(k)} disabled={busy} onChange={(e) => setSel((s) => (e.target.checked ? [...s, k] : s.filter((x) => x !== k)))} /> {l}</label>)}
        {!busy ? <button className="btn-primary" disabled={!pairs.length || !sel.length} onClick={go}>Run audit</button> : <button className="btn-secondary" onClick={() => { stop.current = true; }}>Stop</button>}
        {busy && <span className="text-muted">Running {now}…</span>}
      </div>
      {shown.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="text-xs text-muted"><tr><th className="py-1">Profile</th><th>Pairs</th><th>Setups</th><th>Per pair per week</th><th>A / B / C</th><th>Filled</th><th>Ran to 1R without us</th><th>Avg R / trade</th><th>Likely avg R (95%)</th><th>Total R</th></tr></thead>
            <tbody>{shown.map(([k, l]) => { const p = pool(res[k]); return (
              <tr key={k} className="border-t border-line">
                <td className="py-1 font-medium">{l}</td><td>{p.pairs}/{pairs.length}</td><td>{p.signals}</td><td>{p.weeks ? f(p.signals / p.weeks, 2) : "—"}</td><td>{p.A} / {p.B} / {p.C}</td><td>{p.filled}</td><td>{p.missed}</td>
                <td className={tone(p.mean)}>{f(p.mean, 2)}</td><td className={p.lo > 0 ? "text-good" : p.hi < 0 ? "text-bad" : ""}>{p.lo != null ? `${f(p.lo)} to ${f(p.hi)}` : "—"}</td><td className={tone(p.total)}>{f(p.total)}</td>
              </tr>); })}</tbody>
          </table>
          <p className="text-xs text-muted mt-2">What to look for: a profile that gives clearly more setups per week <b>and</b> whose likely avg R range stays above zero. If the extra setups drag avg R to zero or below, the looser profile is only adding noise. Under about 30 filled trades the range is too wide to decide.</p>
          <details className="mt-3 text-sm"><summary className="cursor-pointer text-muted">Per pair</summary>
            {shown.map(([k, l]) => (
              <div key={k} className="mt-2"><p className="text-xs text-muted uppercase">{l}</p>
                <table className="w-full text-left"><thead className="text-xs text-muted"><tr><th>Pair</th><th>Setups</th><th>Filled</th><th>Avg R</th><th>Total R</th></tr></thead>
                  <tbody>{Object.entries(res[k]).map(([pr, x]) => <tr key={pr} className="border-t border-line/50"><td className="py-0.5">{pr}</td>{x.err ? <td colSpan={4} className="text-bad">{x.err}</td> : <><td>{x.overall.signals}</td><td>{x.overall.filled}</td><td className={tone(x.overall.avgR)}>{f(x.overall.avgR)}</td><td className={tone(x.overall.totalR)}>{f(x.overall.totalR)}</td></>}</tr>)}</tbody></table>
              </div>))}
          </details>
        </div>
      )}
    </div>
  );
}
