import { useEffect, useState, useCallback } from "react";
import { Link } from "react-router-dom";
import { Sunrise, Lock, Unlock, CheckCircle2, Circle } from "lucide-react";
import { supabase } from "../lib/supabaseClient";
import PairPicker from "../components/PairPicker";
import { terminalApi, edgeApi } from "../lib/terminalApi";

const ROUTINE = [
  "Slept and ate. I am physically fit to trade",
  "Checked the economic calendar for today",
  "Marked higher timeframe levels (Daily / H4 highs, lows, FVGs)",
  "Decided today's bias for each pair I will trade",
  "Reviewed my guardrails and rules out loud",
  "Defined the only setups I will take (Unicorn / A-grade only)",
  "Accepted that a skipped day is a good day",
];
const DIRS = ["bullish", "bearish", "neutral"];
const day = () => new Date(new Date().getTime() + 3 * 3600000).toISOString().slice(0, 10); // Nairobi date

export default function Today() {
  const [plan, setPlan] = useState({ bias: {}, routine: ROUTINE.map(() => false), intention: "", locked: false, review: "" });
  const [pairs, setPairs] = useState(["GOLD", "EURUSD", "GBPUSD"]);
  const [added, setAdded] = useState([]);
  const [account, setAccount] = useState(null);
  const [news, setNews] = useState(null);
  const [msg, setMsg] = useState(""), [err, setErr] = useState("");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      const { data, error } = await supabase.from("daily_plans").select("*").eq("user_id", user.id).eq("day", day()).maybeSingle();
      if (error) setErr(error.message.includes("daily_plans") ? "The new tables are missing. Run schema_edge.sql in Supabase." : error.message);
      if (data) setPlan({ bias: data.bias || {}, routine: ROUTINE.map((_, i) => !!(data.routine || [])[i]), intention: data.intention || "", locked: data.locked, review: data.review || "" });
      const { data: sc } = await supabase.from("scanner_config").select("pairs").eq("user_id", user.id).maybeSingle();
      if (sc?.pairs?.length) setPairs(sc.pairs);
      setReady(true);
    })();
    terminalApi.account().then(setAccount).catch(() => {});
    edgeApi.news().then(setNews).catch(() => {});
  }, []);

  const save = useCallback(async (p) => {
    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase.from("daily_plans").upsert({ user_id: user.id, day: day(), bias: p.bias, routine: p.routine, intention: p.intention, locked: p.locked, review: p.review }, { onConflict: "user_id,day" });
    setErr(error ? error.message : ""); return !error;
  }, []);

  const update = (patch) => { if (plan.locked && !("review" in patch) && !("locked" in patch)) return; setPlan((p) => ({ ...p, ...patch })); setMsg(""); };
  const done = plan.routine.filter(Boolean).length;
  const allPairs = [...new Set([...pairs, ...Object.keys(plan.bias || {}), ...added])];
  const biasSet = allPairs.filter((p) => plan.bias[p]?.dir).length;
  const canLock = done === ROUTINE.length && biasSet > 0;

  async function lock() { const next = { ...plan, locked: true }; if (await save(next)) { setPlan(next); setMsg("Plan locked. Your bias for the day is fixed. Trade the plan, not the mood."); } }
  async function saveOnly() { if (await save(plan)) setMsg("Saved."); }
  async function unlock() { if (!confirm("Unlocking lets you change the bias after seeing price move. Only do this if you made a genuine mistake. Continue?")) return; const next = { ...plan, locked: false }; if (await save(next)) setPlan(next); }

  const todays = (news?.events || []).filter((e) => new Date(e.time).toDateString() === new Date().toDateString() && e.impact === "high");
  if (!ready) return <p className="text-muted">Loading...</p>;
  return (
    <div className="max-w-4xl space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold flex items-center gap-2"><Sunrise size={20} className="text-gold" /> Today's plan</h2>
          <p className="text-sm text-muted">The pre-market routine. Finish it, lock your bias, then open the Terminal.</p>
        </div>
        {plan.locked ? <span className="flex items-center gap-1 text-good text-sm"><Lock size={14} /> Locked</span> : <span className="text-warn text-sm">{done}/{ROUTINE.length} done</span>}
      </div>

      {account && (
        <div className="card text-sm flex flex-wrap gap-x-8 gap-y-1">
          <span>Session: <b className="capitalize">{String(account.session || "").replace("_", " ")}</b></span>
          <span>Trades used: <b>{account.tradesUsed}/{account.maxTrades}</b></span>
          <span className={account.tradingAllowed ? "text-good" : "text-bad"}>{account.tradingAllowed ? "Trading open" : "Trading locked"}</span>
          <Link to="/guardrails" className="text-gold underline ml-auto">Guardrails</Link>
        </div>
      )}

      <div className="card space-y-2">
        <h3 className="font-medium">1. Routine</h3>
        {ROUTINE.map((t, i) => (
          <button key={i} disabled={plan.locked} onClick={() => update({ routine: plan.routine.map((v, j) => (j === i ? !v : v)) })} className="flex items-center gap-2 text-left text-sm w-full py-1 disabled:opacity-70">
            {plan.routine[i] ? <CheckCircle2 size={18} className="text-good shrink-0" /> : <Circle size={18} className="text-muted shrink-0" />}
            <span className={plan.routine[i] ? "text-muted line-through" : ""}>{t}</span>
          </button>
        ))}
      </div>

      <div className="card space-y-3">
        <h3 className="font-medium">2. Daily bias</h3>
        <p className="text-xs text-muted">Pick a direction per pair from the higher timeframe. Once locked it cannot be changed today. Search below to add any other symbol for today, or change your standing list in Settings.</p>
        {allPairs.map((p) => (
          <div key={p} className="grid grid-cols-[110px_auto_1fr] items-center gap-3">
            <span className="font-medium text-sm">{p}</span>
            <div className="flex gap-1">
              {DIRS.map((d) => (
                <button key={d} disabled={plan.locked} onClick={() => update({ bias: { ...plan.bias, [p]: { ...plan.bias[p], dir: d } } })}
                  className={`px-3 py-1 rounded-lg text-xs border capitalize ${plan.bias[p]?.dir === d ? (d === "bullish" ? "bg-good text-black border-good" : d === "bearish" ? "bg-bad text-black border-bad" : "bg-gold text-black border-gold") : "border-line text-muted"}`}>{d}</button>
              ))}
            </div>
            <input disabled={plan.locked} className="input !py-1 text-sm" placeholder="Why? (e.g. Daily FVG, swept PDL)" value={plan.bias[p]?.note || ""} onChange={(e) => update({ bias: { ...plan.bias, [p]: { ...plan.bias[p], note: e.target.value } } })} />
          </div>
        ))}
        {!plan.locked && <div className="mt-3"><PairPicker buttonLabel="Add" exclude={allPairs} onPick={(sym) => setAdded((a) => [...a, sym])} placeholder="Add another symbol to today's bias..." /></div>}
      </div>

      <div className="card space-y-2">
        <h3 className="font-medium">3. Intention</h3>
        <input disabled={plan.locked} className="input" placeholder="One sentence. e.g. Wait for the London sweep, take one A-grade trade, stop." value={plan.intention} onChange={(e) => update({ intention: e.target.value })} />
        {todays.length > 0 && (
          <div className="text-sm pt-2">
            <p className="text-muted text-xs uppercase mb-1">High-impact news today (your guardrails block orders around these)</p>
            {todays.map((e, i) => <p key={i}><b>{new Date(e.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</b> {e.currency} {e.title}</p>)}
          </div>
        )}
      </div>

      <div className="flex items-center gap-3">
        {!plan.locked && <button className="btn-secondary" onClick={saveOnly}>Save draft</button>}
        {!plan.locked && <button className="btn-primary flex items-center gap-1 disabled:opacity-50" disabled={!canLock} onClick={lock}><Lock size={14} /> Lock today's plan</button>}
        {plan.locked && <><Link to="/terminal" className="btn-primary">Open Terminal</Link><button className="text-xs text-muted underline flex items-center gap-1" onClick={unlock}><Unlock size={12} /> unlock</button></>}
        {!plan.locked && !canLock && <span className="text-xs text-muted">Finish the routine and set bias for at least one pair.</span>}
      </div>

      {plan.locked && (
        <div className="card space-y-2">
          <h3 className="font-medium">End of day review</h3>
          <textarea className="input min-h-24" placeholder="Did I follow the plan? What did I do well? What will I change tomorrow?" value={plan.review} onChange={(e) => update({ review: e.target.value })} />
          <button className="btn-secondary" onClick={saveOnly}>Save review</button>
        </div>
      )}
      {err && <p className="text-bad text-sm">{err}</p>}
      {msg && <p className="text-good text-sm">{msg}</p>}
    </div>
  );
}
