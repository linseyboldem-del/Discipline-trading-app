import { useEffect, useState } from "react";
import { api } from "../lib/api";
import PairPicker from "../components/PairPicker";
import PairsAudit from "../components/PairsAudit";
import EnginesAudit, { ENGINE_LIST } from "../components/EnginesAudit";
import { FlaskConical, Play } from "lucide-react";

const f = (v, d = 2) => (v == null ? "—" : Number(v).toFixed(d));
const tone = (v) => (v > 0 ? "text-good" : v < 0 ? "text-bad" : "text-body");

function Curve({ pts }) {
  if (!pts?.length) return <p className="text-sm text-muted">No closed trades to draw.</p>;
  const W = 640, H = 150, xs = pts.map((_, i) => i), ys = pts.map((p) => p.r), min = Math.min(0, ...ys), max = Math.max(0.1, ...ys);
  const X = (i) => (i / Math.max(1, xs.length - 1)) * (W - 8) + 4, Y = (v) => H - 8 - ((v - min) / (max - min || 1)) * (H - 16);
  const d = pts.map((p, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${Y(p.r).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-40">
      <line x1="0" x2={W} y1={Y(0)} y2={Y(0)} stroke="currentColor" opacity="0.2" strokeDasharray="4 4" />
      <path d={d} fill="none" stroke="#f5b842" strokeWidth="2" />
      <text x="6" y="14" fontSize="11" fill="currentColor" opacity="0.6">{f(ys[ys.length - 1])}R total</text>
    </svg>
  );
}
const Stat = ({ k, v, c = "" }) => <div className="card !p-4"><p className="text-xs text-muted uppercase">{k}</p><p className={`text-xl font-semibold ${c}`}>{v}</p></div>;

export default function Backtest() {
  const [pairs, setPairs] = useState([]);
  const [pair, setPair] = useState("");
  const [minGrade, setMinGrade] = useState("C");
  const [step, setStep] = useState(4);
  const [costAtr, setCostAtr] = useState(0.06);
  const [entryFrac, setEntryFrac] = useState(0.5);
  const [profile, setProfile] = useState("balanced");
  const [cmp, setCmp] = useState(null);
  const [engine, setEngine] = useState("primary");
  const [engCmp, setEngCmp] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [r, setR] = useState(null);
  useEffect(() => { api.aiStatus().then((s) => { setPairs(s.pairs || []); setPair((p) => p || s.pairs?.[0] || ""); }).catch(() => {}); }, []);

  async function compare() {
    if (!pair) return;
    setBusy(true); setErr(""); setR(null); setEngCmp(null);
    const opts = [[0, "Zone edge"], [0.25, "Quarter in"], [0.5, "Middle"]];
    setCmp(opts.map(([frac, label]) => ({ frac, label, r: null })));
    for (const [frac, label] of opts) {
      try { const r = await api.backtest(pair, step, minGrade, costAtr, frac, profile, engine); setCmp((c) => c.map((x) => (x.frac === frac ? { ...x, r } : x))); }
      catch (e) { setCmp((c) => c.map((x) => (x.frac === frac ? { ...x, err: e.message } : x))); }
    }
    setBusy(false);
  }
  // same pair, same history, same costs: primary engine vs ICT Unicorn engine, side by side
  async function compareEngines() {
    if (!pair) return;
    setBusy(true); setErr(""); setR(null); setCmp(null);
    const list = ENGINE_LIST;
    setEngCmp(list.map(([id, label]) => ({ id, label, r: null })));
    for (const [id] of list) {
      try { const r = await api.backtest(pair, step, minGrade, costAtr, entryFrac, profile, id); setEngCmp((c) => c.map((x) => (x.id === id ? { ...x, r } : x))); }
      catch (e) { setEngCmp((c) => c.map((x) => (x.id === id ? { ...x, err: e.message } : x))); }
    }
    setBusy(false);
  }
  async function run() {
    if (!pair) return;
    setBusy(true); setErr(""); setR(null);
    try { setCmp(null); setEngCmp(null); setR(await api.backtest(pair, step, minGrade, costAtr, entryFrac, profile, engine)); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  const o = r?.overall;
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold flex items-center gap-2"><FlaskConical className="text-gold" size={22} /> Backtest</h2>
        <p className="text-sm text-muted">Replays the signal engine over the history your bridge stored, candle by candle, exactly as the live scanner would have run it, then scores every plan (fills, stops, TP1–TP3) in R. Use it to find which pairs and grades actually pay before you trust them with money.</p>
      </div>

      <div className="card flex flex-wrap items-end gap-3">
        <div><p className="text-xs text-muted mb-1">Pair</p>
          <select className="input" value={pair} onChange={(e) => setPair(e.target.value)}>
            {[...new Set([...pairs, pair].filter(Boolean))].map((p) => <option key={p} value={p}>{p}</option>)}
          </select></div>
        <div className="min-w-[240px] max-w-xs flex-1"><p className="text-xs text-muted mb-1">Or another symbol</p>
          <PairPicker buttonLabel="Use" placeholder="Search..." onPick={(s) => { setPairs((p) => (p.includes(s) ? p : [...p, s])); setPair(s); }} /></div>
        <div><p className="text-xs text-muted mb-1">Minimum grade</p>
          <select className="input" value={minGrade} onChange={(e) => setMinGrade(e.target.value)}><option value="C">C and up (all)</option><option value="B">B and up</option><option value="A">A only</option></select></div>
        <div><p className="text-xs text-muted mb-1">Precision</p>
          <select className="input" value={step} onChange={(e) => setStep(Number(e.target.value))}><option value={1}>Every candle (slow)</option><option value={4}>Every hour (default)</option><option value={8}>Every 2 hours (fast)</option></select></div>
        <div><p className="text-xs text-muted mb-1">Trading costs</p>
          <select className="input" value={costAtr} onChange={(e) => setCostAtr(Number(e.target.value))}><option value={0.03}>Tight (0.03 ATR)</option><option value={0.06}>Typical (0.06 ATR)</option><option value={0.12}>Wide (0.12 ATR)</option><option value={0}>None (unrealistic)</option></select></div>
        <div><p className="text-xs text-muted mb-1">Entry placement</p>
          <select className="input" value={entryFrac} onChange={(e) => setEntryFrac(Number(e.target.value))}><option value={0}>Zone edge (fills most)</option><option value={0.25}>Quarter into the zone</option><option value={0.5}>Middle of the zone (default)</option></select></div>
        <div><p className="text-xs text-muted mb-1">Signal profile</p>
          <select className="input" value={profile} onChange={(e) => setProfile(e.target.value)}><option value="strict">Strict (today)</option><option value="balanced">Balanced</option><option value="wide">Wide</option></select></div>
        <div><p className="text-xs text-muted mb-1">Signal engine</p>
          <select className="input" value={engine} onChange={(e) => setEngine(e.target.value)}><option value="primary">Primary (default)</option><option value="silverbullet">Silver Bullet (time-boxed FVG)</option><option value="asian">Asian-range sweep (London open)</option><option value="trendob">Trend order block retest</option><option value="classic">Classic (previous engine)</option></select></div>
        <button onClick={run} disabled={busy || !pair} className="btn-primary flex items-center gap-2"><Play size={15} /> {busy ? "Replaying history…" : "Run backtest"}</button>
        <button onClick={compare} disabled={busy || !pair} className="btn-secondary" title="Runs the same history three times, once per entry placement">Compare entry placements</button>
        <button onClick={compareEngines} disabled={busy || !pair} className="btn-secondary" title="Runs this pair through all five engines">Compare engines (this pair)</button>
      </div>
      {engCmp && (
        <div className="card text-sm">
          <p className="text-xs text-muted uppercase mb-2">Signal engines on the same history ({pair}, same costs, same entry placement)</p>
          <div className="overflow-x-auto"><table className="w-full text-left">
            <thead className="text-xs text-muted"><tr><th className="py-1">Engine</th><th>Setups</th><th>Filled</th><th>Win rate</th><th>Avg R / trade</th><th>Total R</th><th>Profit factor</th><th>Max drawdown</th><th>Likely avg R (95%)</th><th>Verdict</th></tr></thead>
            <tbody>{engCmp.map((x) => (
              <tr key={x.id} className="border-t border-line">
                <td className="py-1 font-medium">{x.label}</td>
                {x.err ? <td colSpan={9} className="text-bad">{x.err}</td> : x.r ? (<>
                  <td>{x.r.overall.signals}</td><td>{x.r.overall.filled}</td><td>{x.r.overall.winRate ?? "—"}%</td>
                  <td className={tone(x.r.overall.avgR)}>{f(x.r.overall.avgR, 2)}</td><td className={tone(x.r.overall.totalR)}>{f(x.r.overall.totalR)}</td>
                  <td>{f(x.r.overall.profitFactor)}</td><td>{f(x.r.overall.maxDrawdownR)}R</td>
                  <td>{x.r.overall.avgRCI ? `${x.r.overall.avgRCI[0]} to ${x.r.overall.avgRCI[1]}` : "—"}</td>
                  <td className="text-muted">{x.r.verdict?.level === "promising" ? "promising" : x.r.verdict?.level === "negative" ? "losing" : x.r.verdict?.level === "too_few" ? "too few trades" : "unproven"}</td></>) : <td colSpan={9} className="text-muted">Running…</td>}
              </tr>))}
            </tbody>
          </table></div>
          <p className="text-xs text-muted mt-2">Judge the engines on <b>Avg R</b> and the 95% range, not on the number of trades, and only trust a result with at least 30 filled trades. Run it on several pairs before deciding.</p>
        </div>
      )}
      {cmp && (
        <div className="card text-sm">
          <p className="text-xs text-muted uppercase mb-2">Where to place the limit order inside the zone ({pair})</p>
          <table className="w-full text-left">
            <thead className="text-xs text-muted"><tr><th className="py-1">Placement</th><th>Setups</th><th>Filled</th><th>Fill rate</th><th>Ran to 1R without us</th><th>Avg R / trade</th><th>Total R</th><th>Likely avg R (95%)</th></tr></thead>
            <tbody>{cmp.map((x) => (
              <tr key={x.frac} className="border-t border-line">
                <td className="py-1 font-medium">{x.label}</td>
                {x.err ? <td colSpan={7} className="text-bad">{x.err}</td> : x.r ? (<>
                  <td>{x.r.overall.signals}</td><td>{x.r.overall.filled}</td><td>{x.r.overall.fillRate ?? "—"}%</td><td>{x.r.overall.missed}</td>
                  <td className={tone(x.r.overall.avgR)}>{f(x.r.overall.avgR, 2)}</td><td className={tone(x.r.overall.totalR)}>{f(x.r.overall.totalR)}</td>
                  <td>{x.r.overall.avgRCI ? `${x.r.overall.avgRCI[0]} to ${x.r.overall.avgRCI[1]}` : "—"}</td></>) : <td colSpan={7} className="text-muted">Running…</td>}
              </tr>))}
            </tbody>
          </table>
          <p className="text-xs text-muted mt-2">Closer to the edge fills more often but risks more per trade for the same targets. Pick the placement with the best <b>Total R</b> whose range stays above zero, not just the highest fill rate. Small samples (under 30 trades) are a hint, not proof.</p>
        </div>
      )}

      <EnginesAudit pairs={pairs} step={step} minGrade={minGrade} costAtr={costAtr} entryFrac={entryFrac} profile={profile} />

      <PairsAudit pairs={pairs} step={step} minGrade={minGrade} costAtr={costAtr} entryFrac={entryFrac} />

      {err && <p className="text-bad text-sm">{err}</p>}
      {r && (
        <>
          <p className="text-xs text-muted">{r.pair}: {r.candles} M15 candles from {new Date(r.from).toLocaleDateString()} to {new Date(r.to).toLocaleDateString()} · {r.overall.signals} setups found · computed in {(r.ms / 1000).toFixed(1)}s</p>
          {r.verdict && (
            <div className={`card text-sm border-l-4 ${r.verdict.level === "promising" ? "border-good" : r.verdict.level === "negative" ? "border-bad" : "border-warn"}`}>
              <p className="font-semibold mb-1">{r.verdict.level === "promising" ? "Verdict: promising" : r.verdict.level === "negative" ? "Verdict: losing after costs" : r.verdict.level === "too_few" ? "Verdict: not enough trades" : "Verdict: no proven edge yet"}</p>
              <p className="text-muted">{r.verdict.text}</p>
            </div>
          )}
          <div className="card text-sm flex flex-wrap items-center gap-x-6 gap-y-1">
            <span><b>{o.signals}</b> setups found</span>
            <span><b>{o.filled}</b> filled ({o.fillRate ?? "—"}%)</span>
            <span className={o.missed > 0 ? "text-warn" : ""}><b>{o.missed ?? 0}</b> ran to 1R without ever coming back to the entry</span>
            <span className="text-muted">Entry placement: {r.entryFrac === 0 ? "zone edge" : r.entryFrac === 0.25 ? "quarter into the zone" : "middle of the zone"}</span>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
            <Stat k="Trades filled" v={o.filled} />
            <Stat k="Win rate" v={o.winRate == null ? "—" : `${o.winRate}%`} />
            <Stat k="Avg R / trade" v={f(o.avgR, 2)} c={tone(o.avgR)} />
            <Stat k="Total R" v={f(o.totalR)} c={tone(o.totalR)} />
            <Stat k="Profit factor" v={o.profitFactor == null ? "∞" : o.profitFactor} />
            <Stat k="Max drawdown" v={`${f(o.maxDrawdownR)}R`} c="text-warn" />
          </div>
          <div className="grid md:grid-cols-3 gap-3 text-sm">
            <div className="card"><p className="text-xs text-muted uppercase">Likely range (95%)</p>
              <p>Win rate: <b>{o.winRateCI ? `${o.winRateCI[0]}% to ${o.winRateCI[1]}%` : "—"}</b></p>
              <p>Avg R per trade: <b className={o.avgRCI && o.avgRCI[0] > 0 ? "text-good" : o.avgRCI && o.avgRCI[1] < 0 ? "text-bad" : ""}>{o.avgRCI ? `${o.avgRCI[0]} to ${o.avgRCI[1]}` : "—"}</b></p>
              <p className="text-xs text-muted mt-1">If the R range includes 0, luck alone could explain the result.</p></div>
            <div className="card"><p className="text-xs text-muted uppercase">Before vs after costs</p>
              <p>Avg R: <b>{f(r.gross?.avgR, 2)}</b> before, <b className={tone(o.avgR)}>{f(o.avgR, 2)}</b> after</p>
              <p>Total R: <b>{f(r.gross?.totalR)}</b> before, <b className={tone(o.totalR)}>{f(o.totalR)}</b> after</p>
              <p className="text-xs text-muted mt-1">Cost assumed: {r.costAtr} x ATR per trade.</p></div>
            <div className="card"><p className="text-xs text-muted uppercase">Versus random entries</p>
              {r.baseline?.pValue != null ? (<><p>Random entries, same stops and targets: <b>{f(r.baseline.poolAvgR, 2)}R</b> avg</p>
                <p>Chance of beating us by luck: <b className={r.baseline.pValue < 0.05 ? "text-good" : "text-warn"}>{(r.baseline.pValue * 100).toFixed(1)}%</b></p>
                <p className="text-xs text-muted mt-1">Under 5% is encouraging.</p></>) : <p className="text-muted">{r.baseline?.note || "—"}</p>}</div>
          </div>
          {o.filled < 30 && <p className="text-sm text-warn">Only {o.filled} trades: too few to trust. Treat these numbers as a hint, not proof. More history or more pairs would help.</p>}
          <div className="card"><p className="text-xs text-muted uppercase mb-1">Equity curve (cumulative R)</p><Curve pts={o.curve} /></div>
          {r.exits && (
            <div className="card text-sm">
              <p className="text-xs text-muted uppercase mb-2">Exit rules on the same trades</p>
              <table className="w-full text-left"><thead className="text-xs text-muted"><tr><th className="py-1">Exit rule</th><th>Trades</th><th>Win rate</th><th>Avg R / trade</th><th>Likely avg R (95%)</th><th>Total R</th><th>Profit factor</th></tr></thead>
                <tbody>{[["standard", "Partial at 1R + breakeven (today)"], ["tp2", "Hold to TP2, no breakeven"], ["f15", "Fixed 1.5R, no breakeven"]].map(([k, l]) => { const x = r.exits[k]; return (
                  <tr key={k} className="border-t border-line"><td className="py-1">{l}</td><td>{x.filled}</td><td>{x.winRate ?? "—"}%</td><td className={tone(x.avgR)}>{f(x.avgR, 3)}</td><td>{x.avgRCI ? `${x.avgRCI[0]} to ${x.avgRCI[1]}` : "—"}</td><td className={tone(x.totalR)}>{f(x.totalR)}</td><td>{f(x.profitFactor)}</td></tr>); })}</tbody></table>
              <p className="text-xs text-muted mt-2">Same fills and stops, only the exit differs. One pair is a small sample: use "Compare all engines on all my pairs" below for the pooled version.</p>
            </div>)}

          <div className="grid md:grid-cols-3 gap-4">
            {[["By grade", r.byGrade], ["By session", r.bySession], ["Long vs short", r.byDirection], ["Kill zone", r.byKillZone || {}], ...(Object.keys(r.bySbWindow || {}).length ? [["Silver Bullet window", r.bySbWindow]] : [])].map(([title, m]) => (
              <div key={title} className="card text-sm">
                <p className="text-xs text-muted uppercase mb-2">{title}</p>
                {Object.entries(m).length === 0 && <p className="text-muted">—</p>}
                {Object.entries(m).map(([k, v]) => (
                  <div key={k} className="flex justify-between py-1 border-b border-line/50 last:border-0">
                    <span className="capitalize">{k.replace("_", " ")} <span className="text-muted">({v.filled})</span></span>
                    <span className={tone(v.avgR)}>{v.winRate == null ? "—" : `${v.winRate}%`} · {f(v.avgR, 2)}R</span>
                  </div>
                ))}
              </div>
            ))}
          </div>

          <div className="card">
            <p className="text-xs text-muted uppercase mb-2">Latest setups</p>
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead><tr className="text-left text-muted text-xs"><th className="py-1 pr-3">When</th><th className="pr-3">Side</th><th className="pr-3">Grade</th><th className="pr-3">Entry</th><th className="pr-3">Outcome</th><th>R</th></tr></thead>
              <tbody>{r.trades.slice(0, 30).map((t, i) => (
                <tr key={i} className="border-t border-line/50"><td className="py-1 pr-3 whitespace-nowrap">{new Date(t.time).toLocaleString()}</td><td className="pr-3 capitalize">{t.direction}</td><td className="pr-3">{t.grade}</td><td className="pr-3">{Number(Number(t.entry).toPrecision(7))}</td><td className="pr-3">{t.state.replace(/_/g, " ")}</td><td className={tone(t.filled ? t.resultR : 0)}>{t.filled ? f(t.resultR) : "—"}</td></tr>
              ))}</tbody></table></div>
          </div>
          <p className="text-xs text-muted">{r.caveat}</p>
        </>
      )}
    </div>
  );
}
