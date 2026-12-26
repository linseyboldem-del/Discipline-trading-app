import { useEffect, useState } from "react";
import { Sparkles, TrendingUp, TrendingDown, AlertTriangle } from "lucide-react";
import { edgeApi } from "../lib/terminalApi";

const TONE = { good: ["text-good", TrendingUp], bad: ["text-bad", TrendingDown], warn: ["text-warn", AlertTriangle] };
const PERIODS = [["week", "Weekly"], ["month", "Monthly"], ["quarter", "Quarterly"]];
const Stat = ({ k, v, c = "" }) => <div className="card !p-4"><p className="text-xs text-muted uppercase">{k}</p><p className={`text-xl font-semibold ${c}`}>{v}</p></div>;

export default function Reports() {
  const [period, setPeriod] = useState("week");
  const [r, setR] = useState(null);
  const [err, setErr] = useState("");
  useEffect(() => { setR(null); setErr(""); edgeApi.report(period).then(setR).catch((e) => setErr(e.message)); }, [period]);

  return (
    <div className="max-w-4xl space-y-5">
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div>
          <h2 className="text-xl font-semibold flex items-center gap-2"><Sparkles size={20} className="text-gold" /> Reports</h2>
          <p className="text-sm text-muted">Patterns found in your own journal. The more you log (emotion, plan followed), the sharper this gets.</p>
        </div>
        <div className="flex gap-1">{PERIODS.map(([k, l]) => <button key={k} onClick={() => setPeriod(k)} className={`px-3 py-1 rounded-lg border text-sm ${period === k ? "bg-gold text-black border-gold" : "border-line text-muted"}`}>{l}</button>)}</div>
      </div>
      {err && <p className="text-bad text-sm">{err}</p>}
      {!r && !err && <p className="text-muted">Analysing...</p>}
      {r && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <Stat k="Trades" v={r.stats.trades} />
            <Stat k="Win rate" v={`${r.stats.winRate}%`} />
            <Stat k="Total R" v={r.stats.totalR} c={r.stats.totalR >= 0 ? "text-good" : "text-bad"} />
            <Stat k="Expectancy" v={`${r.stats.expectancy}R`} c={r.stats.expectancy >= 0 ? "text-good" : "text-bad"} />
            <Stat k="Plan followed" v={`${r.stats.planFollowed}%`} />
          </div>
          {r.narrative && <div className="card text-sm leading-relaxed"><p className="text-xs text-muted uppercase mb-1">Coach summary</p>{r.narrative}</div>}
          <div className="card space-y-3">
            <h3 className="font-medium">What the data says</h3>
            {r.insights.map((i, k) => { const [c, Icon] = TONE[i.tone] || TONE.warn; return <p key={k} className="flex gap-2 text-sm"><Icon size={16} className={`${c} shrink-0 mt-0.5`} />{i.text}</p>; })}
          </div>
          {r.actions.length > 0 && (
            <div className="card space-y-2 border-gold/50">
              <h3 className="font-medium">Do this next {period}</h3>
              <ol className="list-decimal pl-5 text-sm space-y-1">{r.actions.map((a, i) => <li key={i}>{a}</li>)}</ol>
            </div>
          )}
          <div className="grid md:grid-cols-2 gap-4">
            {[["By session", r.bySession], ["By instrument", r.byPair]].map(([t, rows]) => (
              <div key={t} className="card"><h3 className="font-medium mb-2">{t}</h3>
                {rows.length === 0 ? <p className="text-xs text-muted">Needs at least 3 trades in a group.</p> : (
                  <table className="w-full text-sm"><tbody>{rows.map((b) => <tr key={b.key} className="border-t border-line"><td className="py-1">{b.key}</td><td className="text-right text-muted">{b.n}</td><td className="text-right">{b.winPct}%</td><td className={`text-right ${b.totalR >= 0 ? "text-good" : "text-bad"}`}>{b.totalR}R</td></tr>)}</tbody></table>)}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
