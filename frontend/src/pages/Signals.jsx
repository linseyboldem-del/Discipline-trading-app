import { useEffect, useState } from "react";
import { useActiveEngine, engineOf, ENGINE_LABEL, ENGINES } from "../lib/useEngine";
import { api } from "../lib/api";
import { useNavigate } from "react-router-dom";
import { Radar, RefreshCw, ArrowUpCircle, ArrowDownCircle, ChevronDown, CandlestickChart } from "lucide-react";

const MODEL_LABEL = { sweep_mss_poi: "Sweep → MSS → zone", unicorn: "ICT Unicorn (breaker + FVG)", silver_bullet: "ICT Silver Bullet (FVG in a time window) (retired)", asian_sweep: "Asian-range sweep at the London open (retired)", trend_ob: "Trend order block retest (retired)", crt_range: "CRT: H4 candle range sweep (retired)", msnr_level: "MSNR: fresh / flipped A-V level (retired)", ema_pullback: "EMA pullback (H4 EMA20, Daily trend)", donchian_breakout: "Donchian breakout (H4 20-candle)", opening_range: "Opening-range breakout", mean_reversion: "Bollinger mean reversion (H4)", classic_unicorn: "Classic · FVG + OB overlap", classic_sweep_mss_poi: "Classic · Sweep → MSS → zone", classic_pullback: "Classic · Trend pullback", ob_fvg: "Order block + FVG", breaker: "Breaker block", other: "Single factor" };
const SESSION_LABEL = { asian: "Asian", london: "London KZ", ny_am: "NY AM KZ", ny_pm: "NY PM KZ", other: "Off-hours" };
// 7 significant digits removes float noise from older stored signals (48717.283950000005 -> 48717.28)
const num = (v) => (v == null || v === "" || isNaN(v) ? "—" : String(Number(Number(v).toPrecision(7))));

const STATE_LABEL = {
  pending: ["Pending — wait for price to reach the entry", "border-warn text-warn"], active: ["Entry filled — trade running", "border-good text-good"],
  tp1: ["TP1 hit", "border-good text-good"], tp2: ["TP2 hit", "border-good text-good"], tp3: ["All targets hit", "border-good text-good"],
  tp1_stopped: ["TP1 hit, then stopped at breakeven", "border-line text-muted"], tp2_stopped: ["TP2 hit, then stopped", "border-good text-good"],
  sl: ["Stopped out", "border-bad text-bad"], expired: ["Expired — never filled", "border-line text-muted"], invalidated: ["Invalidated before fill", "border-line text-muted"], missed: ["Missed — price ran to 1R without coming back to the entry", "border-warn text-warn"], time_exit: ["Closed on time limit", "border-line text-muted"],
};
const GRADE_STYLES = {
  A: "border-good text-good",
  B: "border-warn text-warn",
  C: "border-line text-muted",
};

export default function Signals() {
  const [signals, setSignals] = useState([]);
  const [gradeFilter, setGradeFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState("");
  const [scanNote, setScanNote] = useState("");
  const [expanded, setExpanded] = useState({});
  const [stats, setStats] = useState(null);
  const [onlyGoodRR, setOnlyGoodRR] = useState(true);
  const [activeEngine, saveEngine] = useActiveEngine();
  const [view, setView] = useState(null);           // which engine's signals to list: primary | unicorn | both (defaults to the active engine)
  const shown = view || activeEngine;
  const [engMsg, setEngMsg] = useState("");
  const navigate = useNavigate();

  async function loadSignals() {
    setLoading(true);
    try {
      const data = await api.listSignals(gradeFilter || undefined);
      setSignals(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadSignals();
    api.signalStats().then(setStats).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gradeFilter]);

  async function handleScanNow() {
    setScanning(true);
    setError("");
    try {
      const r = await api.runScan(); const res = r?.results || [];
      const live = res.filter((x) => !x.skipped).length, closed = res.filter((x) => x.stale).length, other = res.filter((x) => x.skipped && !x.stale);
      setScanNote(`Scanned ${res.length} pairs at ${new Date().toLocaleTimeString()}: ${live} setups found, ${closed} closed or not live${other.length ? `, ${other.length} with no setup right now` : ""}.`);
      await loadSignals();
    } catch (err) {
      setError(err.message);
    } finally {
      setScanning(false);
    }
  }

  async function updateStatus(id, status) {
    await api.updateSignalStatus(id, status);
    loadSignals();
  }

  function toggleExpanded(id) {
    setExpanded((e) => ({ ...e, [id]: !e[id] }));
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h2 className="text-xl font-semibold flex items-center gap-2">
            <Radar className="text-gold" size={22} /> Signals
          </h2>
          <p className="text-sm text-muted">
            Rule-based ICT/SMC engine: a liquidity sweep, then a structure shift, then a fresh zone — traded with the Daily/H4 trend. Entries are limit orders, stops are ATR-buffered, targets are real liquidity. Still run each through your own checklist.
          </p>
        </div>
        <button onClick={handleScanNow} disabled={scanning} className="btn-primary flex items-center gap-2">
          <RefreshCw size={16} className={scanning ? "animate-spin" : ""} />
          {scanning ? "Scanning..." : "Scan Now"}
        </button>
      </div>

      {scanNote && <div className="card text-sm">{scanNote}</div>}

      {stats?.ALL && stats.ALL.closed > 0 && (
        <div className="card flex flex-wrap gap-x-8 gap-y-2 text-sm">
          {["ALL", "A", "B", "C"].filter((g) => stats[g]).map((g) => (
            <div key={g}>
              <p className="text-xs text-muted">{g === "ALL" ? "All grades" : `Grade ${g}`} · {stats[g].closed} closed</p>
              <p className="font-medium">{stats[g].winRate ?? "—"}% win · avg {stats[g].avgR ?? "—"}R · total {stats[g].totalR}R</p>
            </div>
          ))}
        </div>
      )}

      <div className="card space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted uppercase mr-1">Signal engine</span>
          {[...ENGINES.map((k) => [k, ENGINE_LABEL[k]]), ["both", "Compare all"]].map(([k, label]) => (
            <button key={k} onClick={() => setView(k)} className={`px-3 py-1.5 rounded-lg text-sm border ${shown === k ? "bg-gold text-black border-gold" : "border-line text-muted"}`}>{label}{k !== "both" && activeEngine === k ? " · active" : ""}</button>
          ))}
          {shown !== "both" && shown !== activeEngine && (
            <button onClick={async () => { try { await saveEngine(shown); setEngMsg(`${ENGINE_LABEL[shown]} is now the active engine: its signals send alerts, get the AI opinion and show on the Terminal chart.`); } catch (e) { setEngMsg(e.message); } }} className="px-3 py-1.5 rounded-lg text-sm border border-gold text-gold">Make {ENGINE_LABEL[shown]} the active engine</button>
          )}
        </div>
        <p className="text-xs text-muted">All engines scan every pair on every scan and keep their own signals, so you can judge them on real results. <b>Primary</b> is the redesigned engine (true ICT unicorn zones, honest limit / market entries). <b>EMA pullback</b> buys dips to the H4 EMA20 (sells rallies) in the Daily trend. <b>Donchian breakout</b> follows an H4 close beyond the prior 20-candle high or low. <b>Opening-range breakout</b> trades the break of the first hour after the London and New York opens. <b>Mean reversion</b> fades an H4 close outside its Bollinger band when the Daily trend is flat. These four enter at market when their rule triggers. <b>Classic</b> is the previous logic frozen as a yardstick. The <b>active</b> engine decides which signals send alerts, get the AI second opinion and appear on the Terminal chart.</p>
        {engMsg && <p className="text-xs text-good">{engMsg}</p>}
        {stats?.byEngine && (
          <div className="grid md:grid-cols-3 xl:grid-cols-6 gap-3">
            {ENGINES.map((k) => { const b = stats.byEngine[k]; return (
              <div key={k} className={`rounded-lg border p-3 text-sm ${shown === k ? "border-gold" : "border-line"}`}>
                <p className="font-medium">{ENGINE_LABEL[k]}{activeEngine === k ? <span className="ml-2 text-[11px] px-1.5 py-0.5 rounded bg-gold/20 text-gold">active</span> : null}</p>
                {b ? (<>
                  <p className="text-xs text-muted">{b.signals} signals · {b.pending} waiting · {b.active} running · {b.missed} missed · {b.expired} expired</p>
                  <p className="mt-1">{b.closed ? <><b>{b.winRate ?? "—"}%</b> win · avg <b className={b.avgR > 0 ? "text-good" : b.avgR < 0 ? "text-bad" : ""}>{b.avgR ?? "—"}R</b> · total <b>{b.totalR}R</b> <span className="text-xs text-muted">({b.closed} closed)</span></> : <span className="text-muted">No closed trades yet. Wait for more signals to finish.</span>}</p>
                </>) : <p className="text-xs text-muted">No signals yet.</p>}
              </div>); })}
          </div>
        )}
      </div>

      <div className="flex gap-2">
        {["", "A", "B", "C"].map((g) => (
          <button
            key={g || "all"}
            onClick={() => setGradeFilter(g)}
            className={`px-3 py-1.5 rounded-lg text-sm border ${
              gradeFilter === g ? "bg-gold text-black border-gold" : "border-line text-muted"
            }`}
          >
            {g ? `Grade ${g}` : "All"}
          </button>
        ))}
      </div>

      <label className="flex items-center gap-2 text-sm text-muted w-fit cursor-pointer">
        <input type="checkbox" checked={onlyGoodRR} onChange={(e) => setOnlyGoodRR(e.target.checked)} />
        Hide setups whose planned R:R is below 2 (not worth taking under your rules)
      </label>

      {error && <p className="text-bad">{error}</p>}
      {loading ? (
        <p className="text-muted">Loading...</p>
      ) : signals.length === 0 ? (
        <p className="text-muted">
          No signals yet. Make sure your MT5 bridge is pushing candles, and Rules & Settings has
          your scanner config saved.
        </p>
      ) : (
        <div className="space-y-4">
          {signals.filter((s) => (shown === "both" || engineOf(s) === shown) && (!onlyGoodRR || s.planned_rr == null || Number(s.planned_rr) >= 2)).map((s) => {
            const r = s.reasoning || {};
            const isOpen = !!expanded[s.id];
            return (
              <div key={s.id} className={`card border-2 ${GRADE_STYLES[s.grade] || "border-line"}`}>
                <div className="flex items-start justify-between flex-wrap gap-3">
                  <div className="flex items-center gap-2">
                    {s.direction === "long" ? (
                      <ArrowUpCircle className="text-good" size={20} />
                    ) : (
                      <ArrowDownCircle className="text-bad" size={20} />
                    )}
                    <div>
                      <p className="font-semibold">
                        {s.pair} — {s.direction.toUpperCase()}{" "}
                        <span className={GRADE_STYLES[s.grade]?.split(" ")[1]}>Grade {s.grade}</span>{engineOf(s) !== "primary" && <span className="ml-2 text-[11px] px-1.5 py-0.5 rounded bg-line text-muted">{ENGINE_LABEL[engineOf(s)]} engine</span>}{s.reasoning?.plan?.entryType === "market" && <span className="ml-2 text-[11px] px-1.5 py-0.5 rounded bg-warn/20 text-warn" title="Price already touched the limit level, so this is a market entry with recalculated risk">Market entry</span>}{s.reasoning?.counterTrend && <span className="ml-2 text-[11px] px-1.5 py-0.5 rounded bg-warn/20 text-warn" title="Trades against the Daily trend; H4 agrees (balanced profile)">counter-trend</span>}
                      </p>
                      <p className="text-xs text-muted">
                        {MODEL_LABEL[s.model] || s.model} · {SESSION_LABEL[s.session] || s.session} · HTF bias: {s.htf_bias} ·{" "}
                        {new Date(s.created_at).toLocaleString()}
                      </p>
                    </div>
                  </div>
                  <div className="flex gap-2 text-xs items-center">
                    <button
                      onClick={() => { try { localStorage.setItem("term_pair", s.pair); localStorage.setItem("term_load_signal", JSON.stringify({ id: s.id, pair: s.pair, direction: s.direction, grade: s.grade, entry: s.entry, sl: s.stop_loss, tp: s.take_profit, state: s.reasoning?.lifecycle?.state || null, orderType: s.reasoning?.plan?.entryType === "market" ? "market" : "limit", t: Date.now() })); } catch { /* ignore */ } navigate("/terminal"); }}
                      className="px-2 py-1 rounded border border-gold text-gold flex items-center gap-1"
                    ><CandlestickChart size={12} /> Load in Terminal</button>
                    {["acted_on", "skipped"].map((st) => (
                      <button
                        key={st}
                        onClick={() => updateStatus(s.id, st)}
                        className={`px-2 py-1 rounded border ${
                          s.status === st ? "bg-gold text-black border-gold" : "border-line text-muted"
                        }`}
                      >
                        {st === "acted_on" ? "Took it" : "Skipped"}
                      </button>
                    ))}
                  </div>
                </div>

                {r.lifecycle?.state && STATE_LABEL[r.lifecycle.state] && (
                  <p className={`mt-3 inline-block text-xs px-2 py-1 rounded border ${STATE_LABEL[r.lifecycle.state][1]}`}>
                    {STATE_LABEL[r.lifecycle.state][0]}{r.lifecycle.resultR != null && !["pending", "active", "expired", "invalidated", "missed"].includes(r.lifecycle.state) ? ` · ${r.lifecycle.resultR > 0 ? "+" : ""}${r.lifecycle.resultR}R` : ""}
                  </p>
                )}
                {(r.ai || r.newsRisk) && (
                  <div className="mt-3 flex flex-wrap gap-2 text-xs">
                    {r.ai && (
                      <span className={`px-2 py-1 rounded border ${r.ai.agreement === "agree" ? "border-good text-good" : r.ai.agreement === "disagree" ? "border-bad text-bad" : "border-line text-muted"}`} title={r.ai.summary || ""}>
                        {r.ai.agreement === "agree" ? `AI agrees · ${r.ai.confidence}%` : r.ai.agreement === "disagree" ? `AI disagrees (${r.ai.verdict}) · ${r.ai.confidence}%` : "AI sees no clear trade"}
                      </span>
                    )}
                    {r.newsRisk && <span className="px-2 py-1 rounded border border-warn text-warn">News risk: {r.newsRisk.currency} {r.newsRisk.title}</span>}
                  </div>
                )}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-3 text-sm">
                  <Stat label={r.plan ? "Limit entry" : "Entry"} value={num(s.entry)} />
                  <Stat label="Stop Loss" value={num(s.stop_loss)} />
                  <Stat label={r.plan ? "TP2 (main target)" : "Take Profit"} value={num(s.take_profit)} />
                  <Stat label="Planned R:R" value={s.planned_rr == null ? "no target" : s.planned_rr} />
                </div>
                {r.plan && (
                  <div className="mt-3 text-xs text-muted space-y-1">
                    <p>Zone {num(r.plan.zone?.[0])} – {num(r.plan.zone?.[1])} ({r.plan.zoneType}) · risk {r.plan.riskATR} ATR</p>
                    <p>TP1 {num(r.plan.tp1?.price)} (1R) · TP2 {num(r.plan.tp2?.price)} ({r.plan.tp2?.rr}R, {r.plan.tp2?.basis}){r.plan.tp3 ? ` · TP3 ${num(r.plan.tp3.price)} (${r.plan.tp3.rr}R, ${r.plan.tp3.basis})` : ""}</p>
                    <p>{r.plan.management}</p>
                  </div>
                )}

                <div className="mt-3">
                  <p className="text-xs uppercase text-muted mb-1">Confluences</p>
                  <ul className="list-disc list-inside text-sm text-muted space-y-0.5">
                    {(s.confluences || []).map((c, i) => (
                      <li key={i}>{c}</li>
                    ))}
                  </ul>
                </div>

                {r.gradeExplanation && (
                  <button
                    onClick={() => toggleExpanded(s.id)}
                    className="mt-4 flex items-center gap-1 text-xs text-gold hover:underline"
                  >
                    <ChevronDown size={14} className={`transition-transform ${isOpen ? "rotate-180" : ""}`} />
                    {isOpen ? "Hide full reasoning" : "Why this signal? (full breakdown)"}
                  </button>
                )}

                {isOpen && (
                  <div className="mt-3 pt-3 border-t border-line space-y-3 text-sm">
                    <p className="text-body">{r.gradeExplanation}</p>

                    <ReasonRow label="HTF Bias" detail={r.htfBias?.basis} tag={r.htfBias?.direction} />
                    <ReasonRow
                      label="Session"
                      detail={r.session?.inKillZone ? "Inside an active kill zone." : "Outside the standard kill zones."}
                      tag={r.session?.name}
                    />
                    {r.structureShift && (
                      <ReasonRow label={r.structureShift.type} detail={r.structureShift.detail} tag={r.structureShift.direction} />
                    )}
                    {r.liquiditySweep && (
                      <ReasonRow label="Liquidity Sweep" detail={r.liquiditySweep.detail} tag={r.liquiditySweep.direction} />
                    )}
                    {r.orderBlock && (
                      <ReasonRow label="Order Block" detail={r.orderBlock.detail} tag={r.orderBlock.direction} />
                    )}
                    {r.breaker && (
                      <ReasonRow label="Breaker Block" detail={r.breaker.detail} tag={r.breaker.direction} />
                    )}
                    {r.fvg && <ReasonRow label="Fair Value Gap" detail={r.fvg.detail} tag={r.fvg.direction} />}
                    {r.riskReward && (
                      <ReasonRow
                        label="Risk : Reward"
                        detail={`Planned ${r.riskReward.planned ?? "—"} vs. minimum ${r.riskReward.minimumRequired} required.`}
                        tag={r.riskReward.meetsMinimum ? "meets minimum" : "below minimum"}
                      />
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }) {
  return (
    <div>
      <p className="text-xs text-muted">{label}</p>
      <p className="font-medium">{value ?? "—"}</p>
    </div>
  );
}

function ReasonRow({ label, detail, tag }) {
  return (
    <div className="flex gap-3">
      <div className="w-32 shrink-0 text-xs uppercase text-muted pt-0.5">{label}</div>
      <div className="flex-1">
        <p className="text-body">{detail}</p>
        {tag && <p className="text-xs text-muted mt-0.5 capitalize">{tag}</p>}
      </div>
    </div>
  );
}
