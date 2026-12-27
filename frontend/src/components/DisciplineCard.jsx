import { Link } from "react-router-dom";
import { Gauge, Lock, TrendingUp } from "lucide-react";
import { useDiscipline } from "./useDiscipline";

const money = (n) => (n == null || isNaN(n) ? "—" : `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`);

function Ring({ value }) {
  const r = 34, c = 2 * Math.PI * r, v = value == null ? 0 : value;
  const col = value == null ? "#64748b" : value >= 80 ? "#34d399" : value >= 60 ? "#fbbf24" : "#f87171";
  return (
    <svg viewBox="0 0 90 90" className="w-24 h-24 shrink-0" role="img" aria-label={value == null ? "Edge Score not ready" : `Edge Score ${value} out of 100`}>
      <circle cx="45" cy="45" r={r} fill="none" stroke="currentColor" className="text-line" strokeWidth="8" />
      <circle cx="45" cy="45" r={r} fill="none" stroke={col} strokeWidth="8" strokeLinecap="round" strokeDasharray={`${(v / 100) * c} ${c}`} transform="rotate(-90 45 45)" />
      <text x="45" y="50" textAnchor="middle" className="fill-current" fontSize="22" fontWeight="700">{value == null ? "—" : value}</text>
    </svg>
  );
}

function Bar({ label, used, max, tone = "gold", text }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (used / max) * 100)) : 0;
  const col = tone === "bad" ? "bg-bad" : tone === "good" ? "bg-good" : "bg-gold";
  return (
    <div>
      <div className="flex justify-between text-xs"><span className="text-muted">{label}</span><span>{text}</span></div>
      <div className="mt-1 h-1.5 rounded-full bg-line overflow-hidden"><div className={`h-full ${col}`} style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

export default function DisciplineCard() {
  const { data } = useDiscipline();
  if (!data) return null;
  const { account: a, today: t, edgeScore: e } = data;
  const loss = Math.max(0, -a.todayClosedPnl), gain = Math.max(0, a.todayClosedPnl);
  return (
    <div className="grid md:grid-cols-5 gap-4">
      <div className="card md:col-span-3 space-y-3">
        <div className="flex items-center gap-2">
          {a.tradingAllowed ? <Gauge size={18} className="text-good" /> : <Lock size={18} className="text-bad" />}
          <h3 className="font-medium flex-1">Today's discipline</h3>
          <span className={`text-xs px-2 py-0.5 rounded-full border ${a.tradingAllowed ? "border-good/50 text-good" : "border-bad/50 text-bad"}`}>{a.tradingAllowed ? "Trading open" : a.lock ? "Hard locked" : "Locked"}</span>
        </div>
        {!a.tradingAllowed && <p className="text-sm text-bad">{a.violations?.[0]}</p>}
        <div className="grid sm:grid-cols-2 gap-x-6 gap-y-3">
          <Bar label="Trades used" used={a.tradesUsed} max={a.maxTrades} text={`${a.tradesUsed} of ${a.maxTrades}`} tone={a.tradesUsed >= a.maxTrades ? "bad" : "gold"} />
          <Bar label="Daily loss used" used={loss} max={a.dailyLossLimit} text={`${money(-loss)} of -${money(a.dailyLossLimit).replace("-", "")}`} tone={loss >= a.dailyLossLimit ? "bad" : "gold"} />
          {a.dailyProfitTarget != null
            ? <Bar label="Profit target" used={gain} max={a.dailyProfitTarget} text={`+${money(gain).replace("-", "")} of +${money(a.dailyProfitTarget).replace("-", "")}`} tone="good" />
            : <p className="text-xs text-muted self-end">No daily profit stop. <Link to="/guardrails" className="text-gold underline">Set one</Link></p>}
          {a.maxConsecutiveLosses > 0 && <Bar label="Losses in a row" used={a.consecutiveLosses} max={a.maxConsecutiveLosses} text={`${a.consecutiveLosses} of ${a.maxConsecutiveLosses}`} tone={a.consecutiveLosses >= a.maxConsecutiveLosses ? "bad" : "gold"} />}
        </div>
        <div className="grid grid-cols-4 gap-2 pt-2 border-t border-line text-center">
          {[["Journal trades", t.trades], ["Wins / losses", `${t.wins} / ${t.losses}`], ["Net R", `${t.netR > 0 ? "+" : ""}${t.netR}`], ["Rule breaks", t.broke]].map(([k, v]) => (
            <div key={k}><p className="text-[11px] uppercase tracking-wide text-muted">{k}</p><p className={`font-semibold ${k === "Rule breaks" && v > 0 ? "text-bad" : ""}`}>{v}</p></div>
          ))}
        </div>
        {t.risky > 0 && <p className="text-xs text-warn">{t.risky} trade{t.risky > 1 ? "s" : ""} today entered while FOMO, revenge, tilted or anxious. Step into the <Link to="/sanctuary" className="underline">Sanctuary</Link> before the next one.</p>}
      </div>

      <div className="card md:col-span-2">
        <div className="flex items-center gap-2 mb-3"><TrendingUp size={18} className="text-gold" /><h3 className="font-medium">Edge Score</h3><span className="text-xs text-muted ml-auto">last 30 days</span></div>
        <div className="flex items-center gap-4">
          <Ring value={e.score} />
          <div className="flex-1 space-y-2">
            {Object.values(e.parts).map((p) => (
              <div key={p.label}>
                <div className="flex justify-between text-xs"><span className="text-muted">{p.label}</span><span>{p.value == null ? "—" : `${Math.round(p.value * 100)}%`}</span></div>
                <div className="h-1 rounded-full bg-line overflow-hidden"><div className="h-full bg-accent" style={{ width: `${(p.value || 0) * 100}%` }} /></div>
              </div>
            ))}
          </div>
        </div>
        <p className="text-xs text-muted mt-3">{e.score == null ? `Needs at least 3 closed journal trades (you have ${e.n}).` : "Plan adherence 40%, rules 25%, risk 20%, emotion logging 15%. Not profit: a good score is following your process."}</p>
      </div>
    </div>
  );
}
