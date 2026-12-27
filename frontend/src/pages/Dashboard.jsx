import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ShieldCheck, ShieldAlert, Lock, CandlestickChart, Radar, ArrowRight } from "lucide-react";
import { api } from "../lib/api";
import { terminalApi } from "../lib/terminalApi";
import StatCard from "../components/StatCard";
import EquityChart from "../components/EquityChart";
import DisciplineCard from "../components/DisciplineCard";

const money = (n) => (n == null || isNaN(n) ? "—" : `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const signed = (n) => (n == null || isNaN(n) ? "—" : `${n >= 0 ? "+" : "-"}$${Math.abs(n).toFixed(2)}`);
const tone = (n) => (n > 0 ? "text-good" : n < 0 ? "text-bad" : "");
const NAMES = { ny_am: "NY AM", ny_pm: "NY PM", ob_fvg: "OB + FVG", other: "Other" };
const pretty = (k) => NAMES[k] || k;
const px = (v) => (v == null ? "—" : String(Number(Number(v).toPrecision(8))));
const todayStr = () => new Date().toISOString().slice(0, 10);

export default function Dashboard() {
  const [summary, setSummary] = useState(null);
  const [account, setAccount] = useState(null);
  const [open, setOpen] = useState([]);
  const [signals, setSignals] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.analyticsSummary().then(setSummary).catch((e) => setError(e.message)).finally(() => setLoading(false));
    // paper-trading account + open positions + latest signals; each is optional
    const refresh = () => {
      terminalApi.account().then(setAccount).catch(() => {});
      terminalApi.positions("open").then((r) => setOpen(r.positions)).catch(() => {});
    };
    refresh();
    terminalApi.signals().then((s) => setSignals(Array.isArray(s) ? s : s.signals || [])).catch(() => {});
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, []);

  const checklistDone = useMemo(() => {
    try { const v = JSON.parse(localStorage.getItem(`term_checks_${todayStr()}_GOLD`)); return v?.length ? v.filter(Boolean).length + "/" + v.length : null; } catch { return null; }
  }, []);

  if (loading) return <p className="text-muted">Loading...</p>;
  if (error) return <p className="text-bad">{error}</p>;
  if (!summary) return null;

  const s = summary;
  const topSignals = signals.filter((x) => x.status === "new" && (x.grade === "A" || x.grade === "B")).slice(0, 3);

  return (
    <div className="space-y-6">
      <div className="flex items-end justify-between flex-wrap gap-3">
        <div>
          <h2 className="text-xl font-semibold">Dashboard</h2>
          <p className="text-sm text-muted">Your numbers, not your feelings about your numbers.</p>
        </div>
        <Link to="/terminal" className="btn-primary flex items-center gap-2"><CandlestickChart size={16} /> Open Terminal</Link>
      </div>

      {/* Account strip */}
      {account && (
        <div className="card grid grid-cols-2 md:grid-cols-6 gap-4">
          <Mini label="Balance" value={money(account.balance)} />
          <Mini label="Equity" value={money(account.equity)} />
          <Mini label="Floating P&L" value={signed(account.floating)} cls={tone(account.floating)} />
          <Mini label="Today (closed)" value={signed(account.todayClosedPnl)} cls={tone(account.todayClosedPnl)} />
          <Mini label="Trades today" value={`${account.tradesUsed} / ${account.maxTrades}`} />
          <Mini label="Open positions" value={open.length} />
        </div>
      )}

      <DisciplineCard />

      <div className="grid md:grid-cols-3 gap-4">
        {/* Guardrails */}
        <div className="card md:col-span-1">
          <div className="flex items-center gap-2 mb-3">
            {account && !account.tradingAllowed ? <Lock size={18} className="text-bad" /> : <ShieldCheck size={18} className="text-good" />}
            <h3 className="font-medium">Guardrails</h3>
          </div>
          {account ? (
            <ul className="text-sm space-y-2">
              <Row k="Status" v={account.tradingAllowed ? "Trading open" : "LOCKED"} cls={account.tradingAllowed ? "text-good" : "text-bad"} />
              <Row k="Risk per trade" v={`${account.maxRiskPct}% max`} />
              <Row k="Minimum R:R" v={`${account.minRR}`} />
              <Row k="Trades today" v={`${account.tradesUsed} of ${account.maxTrades}`} />
              {account.dailyLossLimit != null && <Row k="Daily loss limit" v={money(account.dailyLossLimit)} />}
              <Row k="Pre-trade checklist" v={checklistDone || "not started"} />
            </ul>
          ) : <p className="text-sm text-muted">Open the Terminal once to activate your paper account.</p>}
          {account && !account.tradingAllowed && (
            <p className="mt-3 text-sm text-bad flex gap-2"><ShieldAlert size={16} className="shrink-0 mt-0.5" /> {account.violations?.[0]}</p>
          )}
        </div>

        {/* Open positions */}
        <div className="card md:col-span-2">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-medium">Open positions</h3>
            <Link to="/terminal" className="text-xs text-gold flex items-center gap-1">Manage in Terminal <ArrowRight size={12} /></Link>
          </div>
          {open.length === 0 ? <p className="text-sm text-muted">No open positions.</p> : (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-muted text-xs uppercase"><th className="pb-2">Pair</th><th className="pb-2">Side</th><th className="pb-2">Lots</th><th className="pb-2">Entry</th><th className="pb-2">SL</th><th className="pb-2">TP</th></tr></thead>
              <tbody>
                {open.map((p) => (
                  <tr key={p.id} className="border-t border-line">
                    <td className="py-2 font-medium">{p.pair}</td>
                    <td className={`py-2 ${p.direction === "long" ? "text-good" : "text-bad"}`}>{p.direction === "long" ? "BUY" : "SELL"}</td>
                    <td className="py-2">{Number(p.lots).toFixed(2)}</td><td className="py-2">{px(p.entry_price)}</td>
                    <td className="py-2">{px(p.stop_loss)}</td><td className="py-2">{px(p.take_profit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {topSignals.length > 0 && (
            <div className="mt-4 pt-3 border-t border-line">
              <p className="label flex items-center gap-1"><Radar size={12} /> Latest A/B signals</p>
              <div className="flex flex-wrap gap-2 mt-1">
                {topSignals.map((x) => (
                  <Link key={x.id} to="/signals" className="text-xs px-2 py-1 rounded border border-line hover:border-gold">
                    <b>{x.pair}</b> {x.direction.toUpperCase()} · Grade {x.grade}
                  </Link>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-6 gap-4">
        <StatCard label="Closed Trades" value={s.totalTrades} />
        <StatCard label="Win Rate" value={`${s.winRatePercent}%`} tone={s.winRatePercent >= 50 ? "good" : "warn"} />
        <StatCard label="Profit Factor" value={s.profitFactor == null ? "∞" : s.profitFactor} tone={s.profitFactor == null || s.profitFactor >= 1.5 ? "good" : s.profitFactor >= 1 ? "warn" : "bad"} sub="gross win ÷ gross loss" />
        <StatCard label="Expectancy" value={`${s.expectancyR}R`} tone={s.expectancyR > 0 ? "good" : s.expectancyR < 0 ? "bad" : "neutral"} sub="average R per trade" />
        <StatCard label="Total R" value={s.totalR} tone={s.totalR > 0 ? "good" : s.totalR < 0 ? "bad" : "neutral"} />
        <StatCard label="Plan followed" value={s.planFollowedPercent == null ? "—" : `${s.planFollowedPercent}%`} tone={s.planFollowedPercent == null ? "neutral" : s.planFollowedPercent >= 80 ? "good" : "warn"} sub={`Violations ${s.violationRatePercent}%`} />
      </div>

      <div className="grid md:grid-cols-3 gap-4">
        <div className="card md:col-span-2">
          <h3 className="font-medium mb-3">Equity Curve (in R)</h3>
          <EquityChart data={s.equityCurve} />
        </div>
        <div className="card">
          <h3 className="font-medium mb-3">Performance snapshot</h3>
          <ul className="text-sm space-y-2">
            <Row k="Average win" v={`${s.avgWinR}R`} cls="text-good" />
            <Row k="Average loss" v={`-${s.avgLossR}R`} cls="text-bad" />
            <Row k="Best trade" v={`${Number(s.bestR).toFixed(2)}R`} cls="text-good" />
            <Row k="Worst trade" v={`${Number(s.worstR).toFixed(2)}R`} cls="text-bad" />
            <Row k="Current streak" v={s.streak === 0 ? "—" : s.streak > 0 ? `${s.streak} wins` : `${-s.streak} losses`} cls={s.streak > 0 ? "text-good" : s.streak < 0 ? "text-bad" : ""} />
          </ul>
        </div>
      </div>

      <div className="card">
        <h3 className="font-medium mb-3">Daily results (last 5 weeks, in R)</h3>
        <Calendar daily={s.daily} />
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        <Breakdown title="By Pair" data={s.byPair} />
        <Breakdown title="By Session" data={s.bySession} />
        <Breakdown title="By Entry Model" data={s.byModel} />
        <Breakdown title="By Weekday" data={s.byWeekday} order={["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]} />
        <Breakdown title="By Emotion Before Entry" data={s.byEmotion} />
      </div>
    </div>
  );
}

function Mini({ label, value, cls = "" }) {
  return <div><p className="label">{label}</p><p className={`text-lg font-semibold ${cls}`}>{value}</p></div>;
}
function Row({ k, v, cls = "" }) {
  return <li className="flex justify-between"><span className="text-muted">{k}</span><span className={`font-medium ${cls}`}>{v}</span></li>;
}

function Calendar({ daily }) {
  const cells = [];
  const start = new Date(); start.setUTCHours(12, 0, 0, 0);
  const dow = (start.getUTCDay() + 6) % 7; // Monday = 0
  start.setUTCDate(start.getUTCDate() - dow - 28);
  for (let i = 0; i < 35; i++) {
    const d = new Date(start); d.setUTCDate(start.getUTCDate() + i);
    const key = d.toISOString().slice(0, 10);
    cells.push({ key, v: daily?.[key], future: key > todayStr(), day: d.getUTCDate() });
  }
  const max = Math.max(1, ...cells.map((c) => Math.abs(c.v || 0)));
  return (
    <div>
      <div className="grid grid-cols-7 gap-1 text-[10px] text-muted mb-1">{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="text-center">{d}</div>)}</div>
      <div className="grid grid-cols-7 gap-1">
        {cells.map((c) => {
          const a = c.v == null ? 0 : 0.18 + 0.62 * Math.min(1, Math.abs(c.v) / max);
          const bg = c.v == null ? undefined : c.v > 0 ? `rgb(var(--color-good) / ${a})` : c.v < 0 ? `rgb(var(--color-bad) / ${a})` : "rgb(var(--color-border))";
          return (
            <div key={c.key} title={c.v == null ? c.key : `${c.key}: ${c.v}R`} style={{ background: bg }}
              className={`h-12 rounded border border-line text-[10px] p-1 flex flex-col justify-between ${c.future ? "opacity-30" : ""}`}>
              <span className="text-muted">{c.day}</span>
              {c.v != null && <span className="font-semibold text-right">{c.v > 0 ? "+" : ""}{c.v}R</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Breakdown({ title, data, order }) {
  const entries = Object.entries(data || {});
  const rows = order ? order.filter((k) => data?.[k]).map((k) => [k, data[k]]) : entries.sort((a, b) => b[1].totalR - a[1].totalR);
  return (
    <div className="card">
      <h3 className="font-medium mb-3">{title}</h3>
      {rows.length === 0 ? <p className="text-sm text-muted">No data yet.</p> : (
        <table className="w-full text-sm">
          <thead><tr className="text-left text-muted text-xs uppercase"><th className="pb-2">Name</th><th className="pb-2">Trades</th><th className="pb-2">Win %</th><th className="pb-2">Total R</th></tr></thead>
          <tbody>
            {rows.map(([name, x]) => (
              <tr key={name} className="border-t border-line">
                <td className="py-2 capitalize">{pretty(name)}</td><td className="py-2">{x.count}</td>
                <td className="py-2">{x.count ? Math.round((x.wins / x.count) * 100) : 0}%</td>
                <td className={`py-2 ${x.totalR > 0 ? "text-good" : x.totalR < 0 ? "text-bad" : ""}`}>{Number(x.totalR).toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
