import { useEffect, useRef, useState } from "react";
import { Newspaper, RefreshCw, ChevronLeft, ChevronRight } from "lucide-react";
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
  const [view, setView] = useState("month");           // "month" calendar or "list"
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [selDay, setSelDay] = useState(null);          // yyyy-mm-dd or null = whole month
  const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const lastRef = useRef(null);
  const load = (refresh) => {
    setBusy(true);
    return edgeApi.news(refresh).then((d) => {
      setData(d); setErr(""); lastRef.current = d;
      if (refresh) setNote(d.throttled ? `Just refreshed a moment ago. Try again in ${d.retryInSec}s.` : d.refreshed ? `Calendar updated at ${new Date().toLocaleTimeString()}.` : (d.error ? `Could not update the calendar just now, so you are seeing the last saved copy (${new Date(d.fetchedAt).toLocaleTimeString()}). The server retries automatically.` : `The calendar is already up to date (checked ${new Date(d.fetchedAt).toLocaleTimeString()}).`));
    }).catch((e) => { setErr(e.message); if (refresh) setNote(""); }).finally(() => setBusy(false));
  };
  // If the server cannot reach the free feed, fetch it here in the browser (your own connection) and hand it to the server.
  const browserFetch = async () => {
    const urls = ["https://nfs.faireconomy.media/ff_calendar_thisweek.json", "https://nfs.faireconomy.media/ff_calendar_nextweek.json"];
    let raw = [];
    for (const u of urls) { try { const r = await fetch(u); if (r.ok) { const j = await r.json(); if (Array.isArray(j)) raw = raw.concat(j); } } catch { /* blocked by the browser or offline: fine */ } }
    if (!raw.length) return false;
    await edgeApi.newsPush(raw); return true;
  };
  useEffect(() => { load().then(async () => { const d = lastRef.current; if (!d || (!d.error && Date.now() - d.fetchedAt < 3 * 3600 * 1000)) return; try { if (await browserFetch()) await load(); } catch { /* optional */ } }); const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);

  const passes = (e) => (impact === "all" ? e.impact !== "holiday" : impact === "medium" ? ["high", "medium"].includes(e.impact) : e.impact === "high") && (cur === "all" || e.currency === cur);
  const mStart = month.getTime(), mEnd = new Date(month.getFullYear(), month.getMonth() + 1, 1).getTime();
  const monthEvents = (data?.events || []).filter((e) => e.time >= mStart && e.time < mEnd && passes(e));
  const byDay = {}; for (const e of monthEvents) (byDay[dayKey(e.time)] ||= []).push(e);
  const events = view === "month" ? monthEvents.filter((e) => !selDay || dayKey(e.time) === selDay) : (data?.events || []).filter((e) => (impact === "all" ? e.impact !== "holiday" : impact === "medium" ? ["high", "medium"].includes(e.impact) : e.impact === "high") && (cur === "all" || e.currency === cur));
  const currencies = [...new Set((data?.events || []).map((e) => e.currency))].sort();
  const next = (data?.events || []).find((e) => e.impact === "high" && e.time > now);

  return (
    <div className="max-w-5xl space-y-5">
      <div className="flex items-start justify-between">
        <div>
          <h2 className="text-xl font-semibold flex items-center gap-2"><Newspaper size={20} className="text-gold" /> News</h2>
          <p className="text-sm text-muted">Economic calendar (month and list views). Your Guardrails block orders on affected pairs around the high-impact releases.</p>
        </div>
        <button className="btn-secondary flex items-center gap-1 text-sm" disabled={busy} onClick={() => load(true).then(async () => { if (lastRef.current?.error) { try { if (await browserFetch()) await load(); } catch { /* optional */ } } })}><RefreshCw size={14} className={busy ? "animate-spin" : ""} /> {busy ? "Refreshing…" : "Refresh"}</button>
      </div>

      {note && <div className="card text-sm">{note}</div>}
      {data?.fetchedAt > 0 && <p className="text-xs text-muted">Calendar last checked {new Date(data.fetchedAt).toLocaleString()} · refreshes itself every hour on the server · {(data.events || []).length} events saved.</p>}
      {(err || data?.error) && <div className="card border-warn text-sm text-warn">The calendar feed could not be reached ({err || data.error}). News blocking is paused until it loads again. Check the news yourself before trading.</div>}
      {next && <div className="card text-sm"><span className="text-muted">Next high-impact event: </span><b>{next.currency} {next.title}</b> <span className="text-bad">{fmtCountdown(next.time - now)}</span></div>}

      <div className="flex gap-2 flex-wrap items-center text-sm">
        {[["month", "Month"], ["list", "Week list"]].map(([k, l]) => <button key={k} onClick={() => setView(k)} className={`px-3 py-1 rounded-lg border ${view === k ? "bg-gold text-black border-gold" : "border-line text-muted"}`}>{l}</button>)}
        <span className="text-muted">|</span>
        {[["high", "High"], ["medium", "High + Medium"], ["all", "All"]].map(([k, l]) => <button key={k} onClick={() => setImpact(k)} className={`px-3 py-1 rounded-lg border ${impact === k ? "bg-gold text-black border-gold" : "border-line text-muted"}`}>{l}</button>)}
        <select className="input !w-auto !py-1" value={cur} onChange={(e) => setCur(e.target.value)}>
          <option value="all">All currencies</option>{currencies.map((c) => <option key={c}>{c}</option>)}
        </select>
      </div>


      {view === "month" && (() => {
        const first = new Date(month.getFullYear(), month.getMonth(), 1), lead = (first.getDay() + 6) % 7, days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
        const cells = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
        const today = dayKey(now);
        const first_t = (data?.events || [])[0]?.time, last_t = (data?.events || []).slice(-1)[0]?.time;
        return (
          <div className="card">
            <div className="flex items-center justify-between mb-3">
              <button className="btn-secondary !px-2 !py-1" onClick={() => { setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1)); setSelDay(null); }}><ChevronLeft size={16} /></button>
              <b>{month.toLocaleString([], { month: "long", year: "numeric" })}</b>
              <button className="btn-secondary !px-2 !py-1" onClick={() => { setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1)); setSelDay(null); }}><ChevronRight size={16} /></button>
            </div>
            <div className="grid grid-cols-7 gap-1 text-xs text-muted mb-1">{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="text-center">{d}</div>)}</div>
            <div className="grid grid-cols-7 gap-1">
              {cells.map((d, i) => {
                if (!d) return <div key={i} />;
                const k = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
                const ev = byDay[k] || [], hi = ev.filter((e) => e.impact === "high").length, md = ev.filter((e) => e.impact === "medium").length;
                return (
                  <button key={i} onClick={() => setSelDay(selDay === k ? null : k)} className={`rounded-lg border p-1.5 min-h-[58px] text-left ${selDay === k ? "border-gold bg-gold/10" : k === today ? "border-gold/60" : "border-line"} ${ev.length ? "" : "opacity-50"}`}>
                    <div className="text-xs">{d}</div>
                    <div className="flex gap-1 mt-1 flex-wrap">
                      {hi > 0 && <span className="text-[10px] px-1 rounded bg-bad/20 text-bad">{hi} high</span>}
                      {md > 0 && impact !== "high" && <span className="text-[10px] px-1 rounded bg-warn/20 text-warn">{md} med</span>}
                    </div>
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-muted mt-3">
              {selDay ? `Showing ${selDay}. Click the day again to show the whole month.` : "Showing the whole month. Click a day to see just that day."}
              {first_t ? ` Saved calendar covers ${new Date(first_t).toLocaleDateString()} to ${new Date(last_t).toLocaleDateString()}.` : ""} The free feed only publishes this week and next week, so days further ahead fill in as weeks are published; past days are kept.
            </p>
          </div>
        );
      })()}

      <div className="card !p-0 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-xs uppercase text-muted"><tr><th className="text-left p-3">When</th><th className="text-left p-3">Cur</th><th className="text-left p-3">Event</th><th className="p-3">Impact</th><th className="text-right p-3">Forecast</th><th className="text-right p-3">Previous</th><th className="text-right p-3">Countdown</th></tr></thead>
          <tbody>
            {events.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-muted">{data ? "No events for this filter." : "Loading..."}</td></tr>}
            {events.map((e, i) => (
              <tr key={i} className={`border-t border-line ${e.time < now ? "opacity-50" : ""}`}>
                <td className="p-3 whitespace-nowrap">{new Date(e.time).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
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
