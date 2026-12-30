import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { Activity, RefreshCw, CheckCircle2, AlertTriangle, XCircle, Send } from "lucide-react";

const ICON = { ok: [CheckCircle2, "text-good"], warn: [AlertTriangle, "text-warn"], bad: [XCircle, "text-bad"] };
function Row({ s, title, detail }) { const [I, c] = ICON[s]; return <div className="flex gap-3 py-2 border-b border-line/50 last:border-0"><I size={18} className={`${c} shrink-0 mt-0.5`} /><div><p className="font-medium text-sm">{title}</p><p className="text-xs text-muted">{detail}</p></div></div>; }
const ago = (ms) => { if (ms == null) return "never"; const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? "just now" : m < 120 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };

export default function Health() {
  const [h, setH] = useState(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false), [scanMsg, setScanMsg] = useState("");
  const load = () => { setBusy(true); return api.health().then((x) => { setH(x); setErr(""); }).catch((e) => setErr(e.message)).finally(() => setBusy(false)); };
  async function scanNow() {
    setScanMsg("Scanning all your pairs…"); setBusy(true);
    try { const r = await api.runScan(); const res = r.results || []; setScanMsg(`Scan finished at ${new Date().toLocaleTimeString()}: ${res.filter((x) => !x.skipped).length} setups, ${res.filter((x) => x.stale).length} pairs closed or stale, ${res.filter((x) => x.skipped && !x.stale).length} with no setup or no data.`); }
    catch (e) { setScanMsg(e.message); }
    await load();
  }
  useEffect(() => { load(); const t = setInterval(load, 20000); return () => clearInterval(t); }, []);
  async function tg() { setMsg("Sending..."); try { await api.telegramTest(); setMsg("Sent. Check Telegram."); } catch (e) { setMsg(e.message); } }

  const b = h?.bridge, bridgeAge = b?.seenSecAgo;
  return (
    <div className="max-w-4xl space-y-5">
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div>
          <h2 className="text-xl font-semibold flex items-center gap-2"><Activity className="text-gold" size={22} /> System Health</h2>
          <p className="text-sm text-muted">Everything that can silently stop working, in one place. Refreshes every 20 seconds.</p>
        </div>
        <div className="flex gap-2"><button onClick={scanNow} disabled={busy} className="btn-secondary flex items-center gap-2"><Activity size={14} /> Scan now</button><button onClick={load} disabled={busy} className="btn-secondary flex items-center gap-2"><RefreshCw size={14} className={busy ? "animate-spin" : ""} /> {busy ? "Checking…" : "Refresh"}</button></div>
      </div>
      {err && <p className="text-bad text-sm">{err}</p>}
      {scanMsg && <p className="text-sm card">{scanMsg}</p>}
      {h && <p className="text-xs text-muted">Last checked {new Date(h.now).toLocaleTimeString()}</p>}
      {!h && !err && <p className="text-muted">Checking...</p>}
      {h && (
        <>
          <div className="card">
            <Row s={bridgeAge != null && bridgeAge < 30 ? "ok" : bridgeAge != null ? "warn" : "bad"} title="MT5 bridge" detail={bridgeAge == null ? "Not connected. Start Discipline_Bridge.bat with MT5 open and logged in." : `Last heard ${bridgeAge}s ago (version ${b.version}). ${h.catalogSymbols} broker symbols known.`} />
            <Row s={h.backend.schedulerEnabled ? "ok" : "warn"} title="Scanner schedule" detail={h.backend.schedulerEnabled ? `Scans every ${h.backend.scanEveryMin} min. Last scan: ${ago(h.scanner.lastRunAt)}. If this says never, the server just restarted or is asleep.` : "The scheduler is turned off (ENABLE_SCANNER_SCHEDULER=false)."} />
            <Row s={h.ai.configured ? "ok" : "warn"} title="AI analyst" detail={h.ai.configured ? `${h.ai.provider} · ${h.ai.model} · mode ${h.ai.mode} · ${h.ai.callsLast24h}/${h.ai.maxPerDay} analyses in the last 24 h` : "No AI key set. Add GROQ_API_KEY or GEMINI_API_KEY on Render."} />
            <Row s={h.news.error ? (h.news.events ? "warn" : "bad") : "ok"} title="Economic calendar" detail={h.news.error ? `${h.news.error}` : `${h.news.events} events loaded (${ago(h.news.fetchedAt)}).`} />
            <Row s={h.telegram.botTokenSet && h.telegram.chatIdSet && h.telegram.enabled ? "ok" : "warn"} title="Telegram alerts" detail={`Bot token ${h.telegram.botTokenSet ? "set" : "MISSING on Render"} · chat id ${h.telegram.chatIdSet ? "saved" : "missing in Settings"} · alerts ${h.telegram.enabled ? "on" : "off"}`} />
            {(h.security || []).map((x) => <Row key={x.id} s={x.level === "ok" ? "ok" : x.level === "bad" ? "bad" : "warn"} title={`Security: ${({ allowlist: "account allowlist", cors: "browser access", key: "bridge key", exec: "execution kill switch" })[x.id] || x.id}`} detail={x.text} />)}
            <div className="pt-3 flex items-center gap-3"><button onClick={tg} className="btn-secondary flex items-center gap-2"><Send size={14} /> Send test alert</button><span className="text-xs text-muted">{msg}</span></div>
          </div>

          <div className="card">
            <p className="text-xs text-muted uppercase mb-2">Your scanner pairs ({h.pairs.length})</p>
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead><tr className="text-left text-muted text-xs"><th className="py-1 pr-3">Pair</th><th className="pr-3">Data</th><th className="pr-3">M15 candles</th><th>Last scan result</th></tr></thead>
              <tbody>{h.pairs.map((p) => (
                <tr key={p.pair} className="border-t border-line/50 align-top">
                  <td className="py-1.5 pr-3 font-medium">{p.pair}</td>
                  <td className="pr-3"><span className={p.dataStatus === "live" ? "text-good" : p.dataStatus === "missing" ? "text-bad" : "text-warn"}>{p.dataStatus === "live" ? "live" : p.dataStatus === "missing" ? "no data" : "market closed / stale"}</span></td>
                  <td className="pr-3">{p.m15Candles}</td>
                  <td className="text-muted">{!p.scan ? "not scanned yet" : p.scan.skipped ? p.scan.reason : `${p.scan.direction} · grade ${p.scan.grade} (${p.scan.state})`}
                    {p.scan?.funnel && <div className="text-[11px] opacity-70" title="Counted over the last candles scanned: liquidity sweeps found, price reclaimed the level, structure shift confirmed, zone left behind, plan still alive, scored high enough">funnel: {p.scan.funnel.sweeps} sweeps → {p.scan.funnel.reclaimed} reclaimed → {p.scan.funnel.mss} structure shifts → {p.scan.funnel.zones} zones → {p.scan.funnel.alive} still valid → {p.scan.funnel.graded} graded{p.scan.funnel.blockedByDaily ? ` · ${p.scan.funnel.blockedByDaily} direction(s) blocked by Daily trend` : ""}</div>}
                    {p.scan?.funnel && (p.scan.funnel.pbBreaks > 0 || Object.keys(p.scan.funnel.rej || {}).length > 0) && <div className="text-[11px] opacity-70">{p.scan.funnel.pbBreaks > 0 ? `trend pullback model: ${p.scan.funnel.pbBreaks} breaks → ${p.scan.funnel.pbZones} zones → ${p.scan.funnel.pbAlive} still valid · ` : ""}why not: {Object.entries(p.scan.funnel.rej || {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} ×${v}`).join("; ") || "—"}</div>}</td>
                </tr>))}</tbody></table></div>
            {h.pairs.some((p) => p.dataStatus === "missing") && <p className="text-xs text-warn mt-2">"No data" usually means the symbol name does not exist on your broker. Open Rules & Settings and use Fix names.</p>}
          </div>
        </>
      )}
    </div>
  );
}
