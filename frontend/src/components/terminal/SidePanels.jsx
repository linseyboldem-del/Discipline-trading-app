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

export function Alerts({ pair, quote, spec, alerts, setAlerts }) {
  const [price, setPrice] = useState("");
  const add = () => {
    const n = Number(price);
    if (!n || !quote) return;
    setAlerts([...alerts, { id: Date.now(), pair, price: n, dir: n >= quote.bid ? "above" : "below", fired: false }]);
    setPrice("");
  };
  return (
    <div className="tm-pad">
      <div className="tm-row">
        <input className="tm-input" type="number" step={spec.tick_size} placeholder={`Alert price for ${pair}`} value={price} onChange={(e) => setPrice(e.target.value)} />
        <button className="tm-btn" onClick={add}>Add</button>
      </div>
      <p className="tm-muted">Alerts are checked in this browser tab while the Terminal is open (they do not run in the background).</p>
      {alerts.length === 0 && <p className="tm-muted">No alerts.</p>}
      {alerts.map((a) => (
        <div key={a.id} className={`tm-alert ${a.fired ? "fired" : ""}`}>
          <span><b>{a.pair}</b> {a.dir} {a.price}</span>
          <span>{a.fired ? "triggered" : "waiting"} <button className="tm-link" onClick={() => setAlerts(alerts.filter((x) => x.id !== a.id))}>remove</button></span>
        </div>
      ))}
    </div>
  );
}
