import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import PairPicker from "../components/PairPicker";
import AllPairsAnalysis from "../components/AllPairsAnalysis";
import { Bot, Sparkles, ArrowUpCircle, ArrowDownCircle, MinusCircle, CandlestickChart, ChevronDown } from "lucide-react";

const num = (v) => (v == null || v === "" || isNaN(v) ? "—" : String(Number(Number(v).toPrecision(7))));
const STATUS = {
  valid: ["Passed all risk checks", "border-good text-good"], no_trade: ["No trade", "border-line text-muted"],
  rejected: ["Rejected by risk rules", "border-bad text-bad"], error: ["Error", "border-bad text-bad"],
};

export default function AiAnalyst() {
  const [status, setStatus] = useState(null);
  const [pair, setPair] = useState("");
  const [extra, setExtra] = useState([]);
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [open, setOpen] = useState({});
  const [tab, setTab] = useState("one");
  const navigate = useNavigate();

  async function load() { try { setRows(await api.aiAnalyses()); } catch (e) { setError(e.message); } }
  useEffect(() => {
    api.aiStatus().then((s) => { setStatus(s); setPair((p) => p || s.pairs?.[0] || ""); }).catch((e) => setError(e.message));
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function run() {
    if (!pair) return;
    setBusy(true); setError(""); setNote("");
    try {
      const r = await api.aiAnalyze(pair);
      if (r.skipped) setNote(r.reason);
      await load();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold flex items-center gap-2"><Bot className="text-gold" size={22} /> AI Analyst</h2>
        <p className="text-sm text-muted">
          The AI reads your closed D1 / H4 / M15 candles, key liquidity levels and what the rule engine sees, then proposes one plan.
          Every number is re-checked against hard risk rules (stop side, ATR size, 2R minimum) before it can alert you. It is an opinion, not an order.
        </p>
      </div>

      {status && !status.configured && (
        <div className="card border border-warn text-warn text-sm">
          No AI key is set on your Render backend. Add a free GEMINI_API_KEY (aistudio.google.com) or GROQ_API_KEY (console.groq.com) under Render → Environment, then come back.
        </div>
      )}

      <div className="flex gap-2 border-b border-line">
        {[["one", "One pair"], ["all", "All watchlist pairs"]].map(([k, l]) => (
          <button key={k} type="button" onClick={() => setTab(k)} className={`px-4 py-2 text-sm -mb-px border-b-2 ${tab === k ? "border-gold text-gold" : "border-transparent text-muted hover:text-body"}`}>{l}</button>
        ))}
      </div>

      {tab === "all" && (status ? <AllPairsAnalysis status={status} onAnalysed={load} /> : <p className="text-muted text-sm">Loading…</p>)}

      {tab === "one" && (<>
      <div className="card flex flex-wrap items-end gap-3">
        <div>
          <p className="text-xs text-muted mb-1">Pair</p>
          <select className="input" value={pair} onChange={(e) => setPair(e.target.value)}>
            {[...(status?.pairs || []), ...extra.filter((p) => !(status?.pairs || []).includes(p))].map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </div>
        <div className="min-w-[260px] flex-1 max-w-sm">
          <p className="text-xs text-muted mb-1">Or analyse any other symbol</p>
          <PairPicker buttonLabel="Use" exclude={[]} placeholder="Search: silver, oil, USDCAD..." onPick={(s) => { setExtra((e) => (e.includes(s) ? e : [...e, s])); setPair(s); }} />
        </div>
        <button onClick={run} disabled={busy || !status?.configured || !pair} className="btn-primary flex items-center gap-2">
          <Sparkles size={16} className={busy ? "animate-pulse" : ""} /> {busy ? "The AI is reading the chart…" : "Analyse now"}
        </button>
        {status && <p className="text-xs text-muted">Automatic mode: <b>{status.mode}</b> · {status.provider} · {status.model} · max {status.maxPerDay}/day</p>}
      </div>

      {error && <p className="text-bad text-sm">{error}</p>}
      {note && <p className="text-muted text-sm">{note}</p>}

      <div className="space-y-4">
        {rows.length === 0 && <p className="text-muted">No analyses yet. Pick a pair and press Analyse now.</p>}
        {rows.map((a) => {
          const j = a.analysis || {}, st = STATUS[a.status] || STATUS.error, isOpen = !!open[a.id];
          const Icon = a.verdict === "long" ? ArrowUpCircle : a.verdict === "short" ? ArrowDownCircle : MinusCircle;
          return (
            <div key={a.id} className={`card border-2 ${st[1]}`}>
              <div className="flex items-start justify-between flex-wrap gap-3">
                <div className="flex items-center gap-2">
                  <Icon className={a.verdict === "long" ? "text-good" : a.verdict === "short" ? "text-bad" : "text-muted"} size={20} />
                  <div>
                    <p className="font-semibold text-body">{a.pair} — {a.verdict === "none" ? "NO TRADE" : a.verdict.toUpperCase()} {a.status !== "error" && <span className="text-xs text-muted font-normal">· confidence {a.confidence}%</span>}</p>
                    <p className="text-xs text-muted">{new Date(a.created_at).toLocaleString()} · {a.trigger} · {st[0]}</p>
                  </div>
                </div>
                {a.status === "valid" && (
                  <button onClick={() => { try { localStorage.setItem("term_pair", a.pair); } catch { /* ignore */ } navigate("/terminal"); }} className="px-2 py-1 rounded border border-gold text-gold flex items-center gap-1 text-xs">
                    <CandlestickChart size={12} /> Open in Terminal
                  </button>
                )}
              </div>

              {a.summary && <p className="mt-3 text-sm text-body">{a.summary}</p>}
              {a.status === "rejected" && <p className="mt-2 text-sm text-bad">Rejected: {a.reject_reason}</p>}
              {a.status === "error" && <p className="mt-2 text-sm text-bad">{a.reject_reason}</p>}

              {a.verdict !== "none" && a.entry != null && (
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mt-3 text-sm">
                  <Stat label={`Entry (${j.entry_type || "limit"})`} value={num(a.entry)} />
                  <Stat label="Stop loss" value={num(a.stop_loss)} />
                  <Stat label="TP1" value={num(a.tp1)} />
                  <Stat label="TP2" value={num(a.tp2)} />
                  <Stat label={a.tp3 ? `TP3 · RR to TP2 ${a.planned_rr ?? "—"}` : `RR to TP2`} value={a.tp3 ? num(a.tp3) : a.planned_rr ?? "—"} />
                </div>
              )}

              <button onClick={() => setOpen((o) => ({ ...o, [a.id]: !o[a.id] }))} className="mt-4 flex items-center gap-1 text-xs text-gold hover:underline">
                <ChevronDown size={14} className={`transition-transform ${isOpen ? "rotate-180" : ""}`} /> {isOpen ? "Hide details" : "Details, invalidation and rule-engine comparison"}
              </button>
              {isOpen && (
                <div className="mt-3 pt-3 border-t border-line space-y-2 text-sm">
                  {j.bias && <p><span className="text-muted">Bias:</span> {j.bias}</p>}
                  {j.zone && <p><span className="text-muted">Zone:</span> {num(j.zone[0])} – {num(j.zone[1])}</p>}
                  {j.invalidation && <p><span className="text-muted">Invalidation:</span> {j.invalidation}</p>}
                  {j.wait_for && <p><span className="text-muted">Wait for:</span> {j.wait_for}</p>}
                  {j.key_levels?.length > 0 && <p><span className="text-muted">Key levels:</span> {j.key_levels.join(" · ")}</p>}
                  <p><span className="text-muted">Rule engine:</span> {j.engine?.skipped ? `no setup (${j.engine.reason})` : j.engine ? `${j.engine.direction} grade ${j.engine.grade}, entry ${num(j.engine.entry)}` : "—"}{j.agrees_with_rule_engine != null ? ` · AI ${j.agrees_with_rule_engine ? "agrees" : "disagrees"}` : ""}</p>
                  <p className="text-xs text-muted">ATR {num(j.atr)} · price at analysis {num(j.lastClose)} · {a.model} · {a.input_tokens ?? "?"} in / {a.output_tokens ?? "?"} out tokens</p>
                </div>
              )}
            </div>
          );
        })}
      </div>
      </>)}
    </div>
  );
}

function Stat({ label, value }) {
  return <div><p className="text-xs text-muted">{label}</p><p className="font-medium text-body">{value ?? "—"}</p></div>;
}
