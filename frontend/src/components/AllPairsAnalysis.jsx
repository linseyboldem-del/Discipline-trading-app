import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import PairPicker from "./PairPicker";
import { Sparkles, ScanSearch, CandlestickChart, Square } from "lucide-react";

const num = (v) => (v == null || v === "" || isNaN(v) ? "—" : String(Number(Number(v).toPrecision(7))));
const SEC_PER_AI = 16; // the server spaces free-tier AI calls about 15 s apart
const readWatch = () => { try { const v = JSON.parse(localStorage.getItem("term_favs")); return Array.isArray(v) ? v : []; } catch { return []; } };
const ago = (iso) => { const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const biasTone = (b) => (b === "bullish" ? "text-good" : b === "bearish" ? "text-bad" : "text-muted");
const STATE = { pending: "waiting for price to reach the entry", active: "entry just filled" };

export default function AllPairsAnalysis({ status, onAnalysed }) {
  const navigate = useNavigate();
  const watch = useMemo(readWatch, []);
  const scan = status?.pairs || [];
  const all = useMemo(() => [...new Set([...watch, ...scan])], [watch, scan]);
  const [extra, setExtra] = useState([]);
  const [sel, setSel] = useState(() => new Set([...new Set([...readWatch(), ...(status?.pairs || [])])].slice(0, 40)));
  const [rows, setRows] = useState(null);
  const [at, setAt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [scope, setScope] = useState("all");
  const [prog, setProg] = useState(null);
  const [note, setNote] = useState("");
  const [only, setOnly] = useState(false);
  const stop = useRef(false);

  const choices = [...new Set([...all, ...extra])];
  const toggle = (p) => setSel((s) => { const n = new Set(s); n.has(p) ? n.delete(p) : n.add(p); return n; });
  const pick = (list) => setSel(new Set(list.slice(0, 40)));

  const [live, setLive] = useState(false);
  async function scanAll(thenAi = false, quiet = false) {
    if (!sel.size) return;
    if (!quiet) { setBusy(true); setErr(""); setNote(""); }
    try {
      const r = await api.aiOverview([...sel]);
      setRows((old) => (quiet && old ? r.rows.map((x) => { const o = old.find((y) => y.pair === x.pair); return { ...x, ai: o?.ai && (!x.ai || new Date(o.ai.created_at) > new Date(x.ai.created_at)) ? o.ai : x.ai }; }) : r.rows)); setAt(r.at);
      if (thenAi) { // fresh AI opinion on the pairs chosen in the scope box, using the numbers that were just read
        const ok = r.rows.filter((x) => x.ready), list = (scope === "setups" ? ok.filter((x) => !x.engine.skipped) : ok).map((x) => x.pair);
        if (!quiet) setBusy(false);
        if (list.length) await askAi(list); else setNote("No pair has a rule-engine setup right now, so the AI was not asked. Choose 'every pair read' to ask about all of them.");
      }
    } catch (e) { if (!quiet) setErr(e.message); } finally { if (!quiet) setBusy(false); }
  }
  // Live mode: re-read every pair each minute while this tab is open (free, no AI)
  useEffect(() => {
    if (!live) return undefined;
    const t = setInterval(() => { if (!busy && !prog) scanAll(false, true); }, 60000);
    return () => clearInterval(t);
  });

  const setAi = (pair, a) => setRows((rs) => rs.map((r) => (r.pair === pair ? { ...r, ai: a } : r)));
  async function askOne(pair) {
    const r = await api.aiAnalyze(pair);
    if (r.skipped) { setNote(`${pair}: ${r.reason}`); return r; }
    const a = r.analysis; if (a) setAi(pair, { pair, verdict: a.verdict, status: a.status, confidence: a.confidence, summary: a.summary, entry: a.entry, stop_loss: a.stop_loss, tp1: a.tp1, tp2: a.tp2, planned_rr: a.planned_rr, created_at: a.created_at, reject_reason: a.reject_reason });
    return r;
  }
  async function askAi(list) {
    stop.current = false; setErr(""); setNote("");
    for (let i = 0; i < list.length; i++) {
      if (stop.current) break;
      setProg({ done: i, total: list.length, current: list[i] });
      try {
        const r = await askOne(list[i]);
        if (r.skipped && /cooling|daily AI limit/i.test(r.reason)) break; // the free quota is used up: no point continuing
      } catch (e) { setErr(`${list[i]}: ${e.message}`); if (/quota|rate limit|429|No AI key/i.test(e.message)) break; }
    }
    setProg(null); onAnalysed && onAnalysed();
  }

  const ready = (rows || []).filter((r) => r.ready);
  const withSetup = ready.filter((r) => !r.engine.skipped);
  const aiTargets = scope === "setups" ? withSetup.map((r) => r.pair) : ready.map((r) => r.pair);
  const shown = (rows || []).filter((r) => !only || (r.ready && !r.engine.skipped));
  const long = withSetup.filter((r) => r.engine.direction === "bullish").length;

  return (
    <div className="space-y-5">
      <div className="card space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">Pairs to analyse ({sel.size}):</span>
          <button type="button" className="text-xs text-gold hover:underline" onClick={() => pick(watch)}>my Terminal watchlist ({watch.length})</button>
          <button type="button" className="text-xs text-gold hover:underline" onClick={() => pick(scan)}>scanner pairs ({scan.length})</button>
          <button type="button" className="text-xs text-gold hover:underline" onClick={() => pick(choices)}>everything</button>
          <button type="button" className="text-xs text-muted hover:underline" onClick={() => setSel(new Set())}>none</button>
        </div>
        <div className="flex flex-wrap gap-2">
          {choices.length === 0 && <p className="text-sm text-muted">Your Terminal watchlist and scanner list are empty. Search a symbol below.</p>}
          {choices.map((p) => (
            <button type="button" key={p} onClick={() => toggle(p)} className={`px-2.5 py-1 rounded-full border text-sm ${sel.has(p) ? "border-gold text-gold bg-white/5" : "border-line text-muted"}`}>{p}</button>
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[240px] flex-1 max-w-sm"><PairPicker buttonLabel="Add" exclude={choices} placeholder="Add another symbol..." onPick={(s) => { setExtra((e) => [...e, s]); setSel((x) => new Set([...x, s])); }} /></div>
          <button onClick={() => scanAll()} disabled={busy || !sel.size} className="btn-primary flex items-center gap-2"><ScanSearch size={16} className={busy ? "animate-pulse" : ""} /> {busy ? "Scanning…" : `Scan ${sel.size} pair${sel.size === 1 ? "" : "s"} now`}</button>
          <button onClick={() => scanAll(true)} disabled={busy || !!prog || !sel.size || !status?.configured} className="btn-secondary flex items-center gap-2" title="Scans, then asks the AI for a FRESH opinion on the pairs chosen in the 'Ask the AI about' box. Uses your daily AI allowance."><Sparkles size={15} /> Scan + AI on all pairs</button>
          <label className="flex items-center gap-1 text-xs pb-2"><input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /> Live: rescan every minute</label>
        </div>
        <p className="text-xs text-muted">The scan is instant and free and always uses the latest prices: it reads each pair's trend and runs the rule engine. The 'Saved AI opinion' column is the last time the AI was asked (not updated by a scan, because free AI plans allow a limited number of analyses per day). Use 'Scan + fresh AI' or 'Ask AI' to refresh it.</p>
      </div>

      {err && <p className="text-bad text-sm">{err}</p>}
      {note && <p className="text-muted text-sm">{note}</p>}

      {rows && (
        <>
          <div className="card flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            <span><b>{ready.length}</b> pairs read{rows.length > ready.length ? ` · ${rows.length - ready.length} still loading` : ""}</span>
            <span><b className={withSetup.length ? "text-good" : ""}>{withSetup.length}</b> with a rule-engine setup ({long} long, {withSetup.length - long} short)</span>
            <span className="text-muted">scanned {at ? new Date(at).toLocaleTimeString() : ""}</span>
            <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} /> only pairs with a setup</label>
          </div>

          <div className="card flex flex-wrap items-center gap-3 text-sm">
            <Sparkles size={16} className="text-gold" />
            <span>Ask the AI about</span>
            <select className="input" style={{ width: "auto" }} value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="all">every pair read ({ready.length})</option>
              <option value="setups">only pairs with a rule setup ({withSetup.length})</option>
            </select>
            {prog ? (
              <>
                <span className="text-gold">{prog.done + 1} / {prog.total} · reading {prog.current}…</span>
                <button type="button" className="btn-secondary flex items-center gap-1" onClick={() => { stop.current = true; }}><Square size={12} /> Stop</button>
              </>
            ) : (
              <button type="button" disabled={!status?.configured || aiTargets.length === 0} onClick={() => askAi(aiTargets)} className="btn-primary">
                Run AI on {aiTargets.length} pair{aiTargets.length === 1 ? "" : "s"} (about {Math.max(1, Math.round((aiTargets.length * SEC_PER_AI) / 60))} min)
              </button>
            )}
            <span className="text-xs text-muted">Counts toward your {status?.maxPerDay ?? "daily"} analyses per day. Leave this tab open while it runs.</span>
          </div>

          <div className="card overflow-x-auto p-0">
            <table className="w-full text-sm text-left">
              <thead className="text-xs text-muted uppercase">
                <tr><th className="p-3">Pair</th><th>Daily / H4</th><th>Rule engine</th><th>Entry</th><th>Stop · TP2</th><th>Saved AI opinion</th><th></th></tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const e = r.engine, ai = r.ai;
                  const dir = e && !e.skipped ? (e.direction === "bullish" ? "long" : "short") : null;
                  const agree = ai && dir && ai.verdict !== "none" ? (ai.verdict === dir ? "agree" : "disagree") : null;
                  return (
                    <tr key={r.pair} className="border-t border-line align-top">
                      <td className="p-3"><b>{r.pair}</b>{r.ready && <p className="text-xs text-muted">{num(r.price)}</p>}</td>
                      {!r.ready ? <td colSpan={5} className="text-muted">{r.note}</td> : (<>
                        <td><span className={biasTone(r.bias.d1)}>D {r.bias.d1 || "—"}</span><br /><span className={biasTone(r.bias.h4)}>H4 {r.bias.h4 || "—"}</span></td>
                        <td>{e.skipped
                          ? <><span className="text-muted" title={e.reason}>{e.stale ? "Market closed / data not live" : "No setup"}</span><p className="text-xs text-muted" style={{ maxWidth: 230 }}>{String(e.reason || "").slice(0, 110)}{e.funnel ? ` · ${e.funnel.sweeps} sweeps → ${e.funnel.mss} shifts${e.funnel.pbBreaks ? ` · ${e.funnel.pbBreaks} trend breaks` : ""} → ${e.funnel.alive + (e.funnel.pbAlive || 0)} live` : ""}</p></>
                          : <><b className={dir === "long" ? "text-good" : "text-bad"}>{dir === "long" ? "BUY" : "SELL"} · {e.grade}</b><p className="text-xs text-muted">{STATE[e.state] || e.state} · score {e.score ?? "—"}/11</p></>}</td>
                        <td>{e.skipped ? "—" : <>{num(e.entry)}<p className="text-xs text-muted">{e.awayATR} ATR from price</p></>}</td>
                        <td>{e.skipped ? "—" : <>{num(e.stopLoss)} · {num(e.takeProfit)}<p className="text-xs text-muted">{e.plannedRR}R to TP2</p></>}</td>
                        <td>{ai ? (
                          <>
                            <b className={ai.verdict === "long" ? "text-good" : ai.verdict === "short" ? "text-bad" : "text-muted"}>{ai.status === "rejected" ? "Rejected by risk rules" : ai.verdict === "none" ? "No trade" : `${ai.verdict.toUpperCase()} ${ai.confidence}%`}</b>
                            {agree && <span className={`ml-2 text-xs ${agree === "agree" ? "text-good" : "text-warn"}`}>{agree === "agree" ? "agrees with the rules" : "disagrees with the rules"}</span>}
                            <p className="text-xs text-muted">{Date.now() - new Date(ai.created_at).getTime() > 2 * 3600e3 && <span className="mr-1 px-1 rounded bg-warn/20 text-warn" title="The AI is not run on every scan. Press Ask AI, or Scan + fresh AI, for a new opinion.">old</span>}{ago(ai.created_at)}{ai.summary ? ` · ${ai.summary.slice(0, 110)}${ai.summary.length > 110 ? "…" : ""}` : ""}</p>
                          </>) : <span className="text-muted">not asked yet</span>}</td>
                      </>)}
                      <td className="p-3 whitespace-nowrap">
                        {r.ready && <button type="button" disabled={!status?.configured || !!prog} onClick={() => askAi([r.pair])} className="px-2 py-1 rounded border border-line text-xs hover:border-gold mr-1">Ask AI</button>}
                        <button type="button" onClick={() => { try { localStorage.setItem("term_pair", r.pair); } catch { /* ignore */ } navigate("/terminal"); }} className="px-2 py-1 rounded border border-gold text-gold text-xs inline-flex items-center gap-1"><CandlestickChart size={12} /> Chart</button>
                      </td>
                    </tr>
                  );
                })}
                {shown.length === 0 && <tr><td colSpan={7} className="p-4 text-muted">No pair has a rule-engine setup right now. That is normal: setups need a liquidity sweep, a structure shift and a zone. Untick the filter to see every pair.</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted">"Entry" is where the limit order would sit; "ATR from price" shows how far price must come back. The rule engine and the AI are independent opinions: when they agree on direction, the case is stronger; neither is an order. Run your checklist before trading.</p>
        </>
      )}
    </div>
  );
}
