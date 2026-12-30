import { useState } from "react";
import { fmtPrice } from "../../lib/tradeMath";

export const PLAN = {
  name: "Unicorn Model (ICT)",
  subtitle: "Scalping / intraday - D1-H4 bias, M15 entry",
  process: [
    "Establish the D1 / H4 directional bias (structure + premium / discount)",
    "Mark HTF liquidity and the untouched order block / FVG you want to trade from",
    "Wait for a kill zone (London or NY AM)",
    "Wait for the liquidity sweep, then the M15 market-structure shift (candle close, not a wick)",
    "Enter at the OB / FVG overlap with the stop beyond the sweep, targeting opposing liquidity",
  ],
  criteria: [
    "HTF bias is clear and this trade is with it",
    "Liquidity was swept (equal highs/lows or a session extreme)",
    "M15 structure shift confirmed on a candle close",
    "Entry sits in an OB / FVG overlap (or breaker + FVG)",
    "Inside a kill zone (London or NY AM)",
    "Stop is beyond the sweep and at least 1:2 R:R is available",
    "No red-folder news within 30 minutes",
  ],
};

export function PlanPanel({ pair, checks, setChecks, signal, onLoadSignal }) {
  const done = checks.filter(Boolean).length;
  return (
    <div className="tm-pad">
      <h4>{PLAN.name}</h4>
      <p className="tm-muted">{PLAN.subtitle}</p>

      <h5>Charting process</h5>
      <ol className="tm-steps">{PLAN.process.map((s) => <li key={s}>{s}</li>)}</ol>

      <h5>Entry criteria for {pair} <span className="tm-muted">({done}/{PLAN.criteria.length})</span></h5>
      {PLAN.criteria.map((c, i) => (
        <label key={c} className="tm-check">
          <input type="checkbox" checked={!!checks[i]} onChange={() => setChecks(checks.map((v, j) => (j === i ? !v : v)))} />
          <span>{c}</span>
        </label>
      ))}
      <button className="tm-link" onClick={() => setChecks(PLAN.criteria.map(() => false))}>Reset checklist</button>

      {signal && (
        <div className="tm-signal">
          <h5>Latest scanner signal</h5>
          <p><b>{signal.grade}</b> · {signal.direction === "long" ? "BUY" : "SELL"} · {signal.model}</p>
          <p className="tm-muted">Entry {signal.entry} · SL {signal.stop_loss} · TP {signal.take_profit}</p>
          <button className="tm-link" onClick={onLoadSignal}>Load into order ticket</button>
          <p className="tm-muted">Loading a signal never ticks your checklist for you.</p>
        </div>
      )}
    </div>
  );
}

export function Watchlist({ pairs, quotes, specs, pair, onSelect, onRemove, onAdd }) {
  return (
    <div className="tm-pad">
      <table className="tm-table tight">
        <thead><tr><th>Pair</th><th>Bid</th><th>Ask</th><th>Spr</th><th></th></tr></thead>
        <tbody>
          {pairs.map((p) => {
            const q = quotes[p], sp = specs[p];
            const stale = !q || q.state !== "live";
            return (
              <tr key={p} className={p === pair ? "sel" : ""} onClick={() => onSelect(p)}>
                <td><i className={`dot ${stale ? "off" : "on"}`} /> <b>{p}</b></td>
                <td>{q ? fmtPrice(q.bid, sp) : "—"}</td>
                <td>{q ? fmtPrice(q.ask, sp) : "—"}</td>
                <td>{q && sp ? Math.round((q.ask - q.bid) / sp.tick_size) : "—"}</td>
                <td className="act" onClick={(e) => e.stopPropagation()}>{onRemove && <button title="Remove from watchlist" onClick={() => onRemove(p)}>×</button>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {onAdd && <button className="tm-btn wide" onClick={onAdd}>+ Add instrument</button>}
      <p className="tm-hint">Grey dot = market closed or no price.</p>
    </div>
  );
}

// Live limits at the top of the side column: what is left today, and whether you are locked.
export function DisciplinePanel({ account }) {
  const [open, setOpen] = useState(true);
  if (!account) return null;
  const a = account;
  const loss = Math.max(0, -a.todayClosedPnl), gain = Math.max(0, a.todayClosedPnl);
  const bar = (label, used, max, txt, cls = "") => (
    <div className="tm-disc-row" key={label}>
      <div className="tm-row between"><span className="tm-label">{label}</span><span>{txt}</span></div>
      <div className="tm-bar"><i className={cls} style={{ width: `${max > 0 ? Math.min(100, (used / max) * 100) : 0}%` }} /></div>
    </div>
  );
  return (
    <div className={`tm-disc ${a.tradingAllowed ? "" : "locked"}`}>
      <button className="tm-disc-head" onClick={() => setOpen(!open)}>
        <b>Discipline</b>
        <span className={a.tradingAllowed ? "ok" : "no"}>{a.tradingAllowed ? "Trading open" : a.lock ? "Hard locked" : "Locked"}</span>
        <span className="tm-muted">{open ? "−" : "+"}</span>
      </button>
      {!a.tradingAllowed && <p className="tm-disc-msg">{a.violations?.[0]}</p>}
      {open && (
        <div className="tm-disc-body">
          {bar("Trades", a.tradesUsed, a.maxTrades, `${a.tradesUsed} / ${a.maxTrades}`, a.tradesUsed >= a.maxTrades ? "bad" : "")}
          {bar("Loss today", loss, a.dailyLossLimit, `${(-loss).toFixed(2)} / -${Number(a.dailyLossLimit || 0).toFixed(2)}`, loss >= a.dailyLossLimit ? "bad" : "")}
          {a.dailyLossUsd != null && <p className="tm-muted tm-disc-foot" style={a.dailyLossUsd < a.dailyLossPctAmount * 0.5 ? { color: "#f5b842" } : undefined}>Daily loss limit = the lower of {a.dailyLossPct}% (${Number(a.dailyLossPctAmount).toFixed(2)}) and your ${Number(a.dailyLossUsd).toFixed(2)} dollar cap{a.dailyLossUsd < a.dailyLossPctAmount * 0.5 ? " ← the dollar cap is the one that applies. Change it on Guardrails." : "."}</p>}
          {a.dailyProfitTarget != null && bar("Profit target", gain, a.dailyProfitTarget, `+${gain.toFixed(2)} / +${a.dailyProfitTarget.toFixed(2)}`, "good")}
          {a.maxConsecutiveLosses > 0 && bar("Losses in a row", a.consecutiveLosses, a.maxConsecutiveLosses, `${a.consecutiveLosses} / ${a.maxConsecutiveLosses}`, a.consecutiveLosses >= a.maxConsecutiveLosses ? "bad" : "")}
          <p className="tm-muted tm-disc-foot">Risk cap {a.maxRiskPct}%{a.maxRiskUsd ? ` / $${a.maxRiskUsd}` : ""} per trade · min R:R {a.minRR}</p>
        </div>
      )}
    </div>
  );
}

// Alerts now live on the server: they keep watching with the Terminal closed and message your Telegram when price crosses.
export function Alerts({ pair, quote, spec, alerts, onAdd, onRemove, mode, error }) {
  const [price, setPrice] = useState("");
  const [note, setNote] = useState("");
  const add = async () => {
    const n = Number(price);
    if (!n) return;
    await onAdd({ pair, price: n, dir: quote ? (n >= quote.bid ? "above" : "below") : undefined, note: note.trim() || undefined });
    setPrice(""); setNote("");
  };
  const waiting = alerts.filter((a) => !a.fired_at && !a.fired), done = alerts.filter((a) => a.fired_at || a.fired);
  return (
    <div className="tm-pad">
      <div className="tm-row">
        <input className="tm-input" type="number" step={spec.tick_size} placeholder={`Alert price for ${pair}`} value={price} onChange={(e) => setPrice(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
        <button className="tm-btn" onClick={add}>Add</button>
      </div>
      <input className="tm-input" style={{ width: "100%", marginTop: 6 }} maxLength={120} placeholder="Note (optional), e.g. London high sweep" value={note} onChange={(e) => setNote(e.target.value)} />
      {mode === "server"
        ? <p className="tm-muted">Server alerts: checked every few seconds while your bridge is running, even with this page closed. If Telegram is on in Settings, you get a message.</p>
        : <p className="tm-muted">Saved in this browser only ({error || "server alerts not set up"}). Run schema_v26.sql in Supabase to get alerts that work with the page closed.</p>}
      {alerts.length === 0 && <p className="tm-muted">No alerts.</p>}
      {[...waiting, ...done].map((a) => {
        const fired = !!(a.fired_at || a.fired);
        return (
          <div key={a.id} className={`tm-alert ${fired ? "fired" : ""}`}>
            <span><b>{a.pair}</b> {a.dir} {a.price}{a.note ? <span className="tm-muted"> · {a.note}</span> : null}</span>
            <span>{fired ? "triggered" : "waiting"} <button className="tm-link" onClick={() => onRemove(a.id)}>remove</button></span>
          </div>
        );
      })}
    </div>
  );
}
