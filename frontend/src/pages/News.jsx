import { useEffect, useState } from "react";
import { Newspaper, RefreshCw } from "lucide-react";
import { edgeApi } from "../lib/terminalApi";

const COLOR = { high: "text-bad", medium: "text-warn", low: "text-muted", holiday: "text-muted" };
const fmtCountdown = (ms) => {
  const a = Math.abs(ms), m = Math.floor(a / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  const t = d ? `${d}d ${h % 24}h` : h ? `${h}h ${m % 60}m` : `${m}m`;
  return ms >= 0 ? `in ${t}` : `${t} ago`;
};

export default function News() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [impact, setImpact] = useState("high");
  const [cur, setCur] = useState("all");
  const [now, setNow] = useState(Date.now());

  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const load = (refresh) => {
    setBusy(true);
    return edgeApi.news(refresh).then((d) => {
      setData(d); setErr("");
      if (refresh) setNote(d.throttled ? `Just refreshed a moment ago. Try again in ${d.retryInSec}s.` : d.refreshed ? `Calendar updated at ${new Date().toLocaleTimeString()}.` : `The free calendar feed is rate-limiting us, so you are seeing the last saved copy (${new Date(d.fetchedAt).toLocaleTimeString()}). It retries automatically every few minutes.`);
    }).catch((e) => { setErr(e.message); if (refresh) setNote(""); }).finally(() => setBusy(false));
  };
  useEffect(() => { load(); const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);

  const events = (data?.events || []).filter((e) => (impact === "all" ? e.impact !== "holiday" : impact === "medium" ? ["high", "medium"].includes(e.impact) : e.impact === "high") && (cur === "all" || e.currency === cur));
  const currencies = [...new Set((data?.events || []).map((e) => e.currency))].sort();
  const next = (data?.events || []).find((e) => e.impact === "high" && e.time > now);

  return (
    <div className="max-w-5xl space-y-5">
      <div className="flex items-start justify-between">
        <div>
          <h2 className="text-xl font-semibold flex items-center gap-2"><Newspaper size={20} className="text-gold" /> News</h2>
          <p className="text-sm text-muted">This week's economic calendar. Your Guardrails block orders on affected pairs around the high-impact releases.</p>
        </div>
        <button className="btn-secondary flex items-center gap-1 text-sm" disabled={busy} onClick={() => load(true)}><RefreshCw size={14} className={busy ? "animate-spin" : ""} /> {busy ? "Refreshing…" : "Refresh"}</button>
      </div>

      {note && <div className="card text-sm">{note}</div>}
      {(err || data?.error) && <div className="card border-warn text-sm text-warn">The calendar feed could not be reached ({err || data.error}). News blocking is paused until it loads again. Check the news yourself before trading.</div>}
      {next && <div className="card text-sm"><span className="text-muted">Next high-impact event: </span><b>{next.currency} {next.title}</b> <span className="text-bad">{fmtCountdown(next.time - now)}</span></div>}

      <div className="flex gap-2 flex-wrap items-center text-sm">
        {[["high", "High"], ["medium", "High + Medium"], ["all", "All"]].map(([k, l]) => <button key={k} onClick={() => setImpact(k)} className={`px-3 py-1 rounded-lg border ${impact === k ? "bg-gold text-black border-gold" : "border-line text-muted"}`}>{l}</button>)}
        <select className="input !w-auto !py-1" value={cur} onChange={(e) => setCur(e.target.value)}>
          <option value="all">All currencies</option>{currencies.map((c) => <option key={c}>{c}</option>)}
        </select>
      </div>

      <div className="card !p-0 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-xs uppercase text-muted"><tr><th className="text-left p-3">When</th><th className="text-left p-3">Cur</th><th className="text-left p-3">Event</th><th className="p-3">Impact</th><th className="text-right p-3">Forecast</th><th className="text-right p-3">Previous</th><th className="text-right p-3">Countdown</th></tr></thead>
          <tbody>
            {events.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-muted">{data ? "No events for this filter." : "Loading..."}</td></tr>}
            {events.map((e, i) => (
              <tr key={i} className={`border-t border-line ${e.time < now ? "opacity-50" : ""}`}>
                <td className="p-3 whitespace-nowrap">{new Date(e.time).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}</td>
                <td className="p-3 font-medium">{e.currency}</td><td className="p-3">{e.title}</td>
                <td className={`p-3 text-center capitalize ${COLOR[e.impact]}`}>{e.impact}</td>
                <td className="p-3 text-right">{e.forecast || "-"}</td><td className="p-3 text-right">{e.previous || "-"}</td>
                <td className="p-3 text-right text-muted whitespace-nowrap">{fmtCountdown(e.time - now)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted">Times shown in your device's time zone. Data: Forex Factory weekly calendar feed.</p>
    </div>
  );
}
