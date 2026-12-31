import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { pnlFor, exitFill, fmtPrice, fmtMoney, fmtSigned } from "../../lib/tradeMath";

function dur(from) {
  if (!from) return "—";
  const s = Math.max(0, (Date.now() - new Date(from).getTime()) / 1000);
  if (s < 60) return `${Math.floor(s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

export default function PositionsPanel({ account, open, pending, closed, quotes, specs, onClose, onCloseAll, onCancel, onSelect, onBreakeven, onPartial }) {
  const [tab, setTab] = useState("open");
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem("term_pos_collapsed") === "1"; } catch { return false; } });
  const toggle = (v) => { setCollapsed(v); try { localStorage.setItem("term_pos_collapsed", v ? "1" : "0"); } catch { /* ignore */ } };
  const rows = tab === "open" ? open : tab === "pending" ? pending : closed;
  const live = (p) => {
    const q = quotes[p.pair];
    return q && specs[p.pair] ? pnlFor(p.direction, Number(p.entry_price), exitFill(p.direction, q), Number(p.lots), specs[p.pair]) : null;
  };
  const cls = (n) => (n == null ? "" : n >= 0 ? "up" : "down");

  return (
    <div className={"tm-bottom" + (collapsed ? " collapsed" : "")}>
      <div className="tm-bottom-bar">
        <div className="tm-tabs">
          {[["open", `Open Positions (${open.length})`], ["pending", `Pending Orders (${pending.length})`], ["closed", "Closed Positions"]].map(([k, l]) => (
            <button key={k} className={tab === k ? "on" : ""} onClick={() => { setTab(k); if (collapsed) toggle(false); }}>{l}</button>
          ))}
        </div>
        <button className="tm-collapse" title={collapsed ? "Expand positions" : "Minimise positions to give the chart more room"} onClick={() => toggle(!collapsed)}>{collapsed ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</button>
        {account && (
          <div className="tm-stats">
            <div><span>Balance</span><b>{fmtMoney(account.balance)}</b></div>
            <div><span>Floating P&amp;L</span><b className={cls(account.floating)}>{fmtSigned(account.floating)}</b></div>
            <div><span>Equity</span><b>{fmtMoney(account.equity)}</b></div>
            <div><span>Today closed</span><b className={cls(account.todayClosedPnl)}>{fmtSigned(account.todayClosedPnl)}</b></div>
            <div><span>Trades</span><b>{account.tradesUsed}/{account.maxTrades}</b></div>
            <button className="tm-exit" disabled={!open.length} onClick={() => window.confirm(`Close all ${open.length} open position(s) at market?`) && onCloseAll()}>Exit All</button>
          </div>
        )}
      </div>

      {!collapsed && <div className="tm-table-wrap">
        <table className="tm-table">
          <thead>
            <tr>
              <th>Instrument</th><th>Direction</th><th>Size</th>
              <th>{tab === "closed" ? "Entry / Exit" : "Entry"}</th>{tab === "open" && <th>Current</th>}
              <th>Stop Loss</th><th>Take Profit</th>
              <th>{tab === "closed" ? "P&L (R)" : "P&L"}</th>
              <th>{tab === "closed" ? "Closed by" : "Duration"}</th><th></th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={10} className="tm-empty">{tab === "open" ? "No open positions" : tab === "pending" ? "No pending orders" : "No closed positions yet"}</td></tr>}
            {rows.map((p) => {
              const sp = specs[p.pair] || { digits: 2 };
              const pnl = tab === "open" ? live(p) : tab === "closed" ? Number(p.pnl) : null;
              const q = quotes[p.pair];
              return (
                <tr key={p.id} onClick={() => onSelect(p.pair)}>
                  <td><b>{p.pair}</b>{p.relay_state && <span className={`tm-mt5 ${p.relay_error ? "err" : ""}`} title={p.relay_error || `MT5 ticket ${p.mt5_ticket || "pending"}`}>MT5{p.relay_state === "sending" ? " · sending…" : p.relay_state === "closing" ? " · closing…" : p.relay_state === "working" ? " · resting in MT5" : p.relay_state === "cancelling" ? " · cancelling…" : ""}</span>}{p.relay_error && p.status !== "closed" && <div className="tm-relay-err">{p.relay_error}</div>}</td>
                  <td className={p.direction === "long" ? "up" : "down"}>{p.direction === "long" ? "BUY" : "SELL"}{tab === "pending" ? ` ${p.order_type}` : ""}</td>
                  <td>{Number(p.lots).toFixed(2)}</td>
                  <td>{fmtPrice(p.entry_price, sp)}{tab === "closed" ? ` → ${fmtPrice(p.close_price, sp)}` : ""}</td>
                  {tab === "open" && <td>{q ? fmtPrice(exitFill(p.direction, q), sp) : "—"}</td>}
                  <td>{fmtPrice(p.stop_loss, sp)}</td><td>{fmtPrice(p.take_profit, sp)}</td>
                  <td className={cls(pnl)}>{pnl == null ? "—" : fmtSigned(pnl)}{tab === "closed" && p.r_multiple != null ? ` (${Number(p.r_multiple).toFixed(2)}R)` : ""}</td>
                  <td>{tab === "closed" ? (p.close_reason || "").replace("_", " ") : dur(p.opened_at || p.created_at)}</td>
                  <td className="act" onClick={(e) => e.stopPropagation()}>
                    {tab === "open" && <>
                      <button title="Move the stop to your entry price" onClick={() => onBreakeven(p.id)}>BE</button>
                      <button title="Close half at market, keep the rest running" onClick={() => onPartial(p.id)}>50%</button>
                      <button onClick={() => onClose(p.id)}>Close</button></>}
                    {tab === "pending" && <button onClick={() => onCancel(p.id)}>Cancel</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>}
    </div>
  );
}
