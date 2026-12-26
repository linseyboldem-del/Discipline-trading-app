import { useEffect, useState } from "react";
import { supabase } from "../lib/supabaseClient";
import TradeForm from "../components/TradeForm";
import { Plus } from "lucide-react";

export default function Journal() {
  const [trades, setTrades] = useState([]);
  const [showForm, setShowForm] = useState(false);
  const [editingTrade, setEditingTrade] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [fPair, setFPair] = useState("");
  const [fOutcome, setFOutcome] = useState("");
  const [fText, setFText] = useState("");

  async function loadTrades() {
    setLoading(true);
    const { data, error } = await supabase
      .from("trades")
      .select("*")
      .order("trade_date", { ascending: false })
      .order("created_at", { ascending: false });

    if (error) setError(error.message);
    else setTrades(data);
    setLoading(false);
  }

  useEffect(() => {
    loadTrades();
  }, []);

  const pairs = [...new Set(trades.map((t) => t.pair).filter(Boolean))].sort();
  const shown = trades.filter((t) =>
    (!fPair || t.pair === fPair) && (!fOutcome || t.outcome === fOutcome) &&
    (!fText || `${t.notes || ""} ${t.model || ""} ${t.emotion_before || ""}`.toLowerCase().includes(fText.toLowerCase())));
  const done = shown.filter((t) => t.outcome !== "open");
  const totalR = done.reduce((a, t) => a + Number(t.realized_r || 0), 0);
  const winPct = done.length ? Math.round((done.filter((t) => Number(t.realized_r) > 0).length / done.length) * 100) : 0;
  const planPct = shown.length ? Math.round((shown.filter((t) => t.followed_plan).length / shown.length) * 100) : 0;
  const rr = (v) => (v == null || v === "" ? "—" : String(Number(Number(v).toFixed(2))));

  function openNewTradeForm() {
    setEditingTrade(null);
    setShowForm(true);
  }

  function openEditForm(trade) {
    setEditingTrade(trade);
    setShowForm(true);
  }

  function closeForm() {
    setShowForm(false);
    setEditingTrade(null);
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold">Journal</h2>
          <p className="text-sm text-muted">
            Every trade, logged the same way, every time. Click a row to edit or close it out.
          </p>
        </div>
        <button className="btn-primary flex items-center gap-2" onClick={showForm ? closeForm : openNewTradeForm}>
          <Plus size={16} /> {showForm ? "Close" : "Add Trade"}
        </button>
      </div>

      {showForm && (
        <TradeForm
          trade={editingTrade}
          onSaved={() => {
            closeForm();
            loadTrades();
          }}
          onCancel={closeForm}
        />
      )}

      {trades.length > 0 && (
        <div className="card flex flex-wrap items-center gap-x-6 gap-y-3">
          <div><p className="label">Showing</p><p className="font-semibold">{shown.length} trades</p></div>
          <div><p className="label">Net result</p><p className={`font-semibold ${totalR > 0 ? "text-good" : totalR < 0 ? "text-bad" : ""}`}>{totalR > 0 ? "+" : ""}{totalR.toFixed(2)}R</p></div>
          <div><p className="label">Win rate</p><p className="font-semibold">{winPct}%</p></div>
          <div><p className="label">Plan followed</p><p className="font-semibold">{planPct}%</p></div>
          <div className="flex gap-2 ml-auto flex-wrap">
            <select className="input !w-auto" value={fPair} onChange={(e) => setFPair(e.target.value)}>
              <option value="">All pairs</option>{pairs.map((p) => <option key={p}>{p}</option>)}
            </select>
            <select className="input !w-auto" value={fOutcome} onChange={(e) => setFOutcome(e.target.value)}>
              <option value="">All outcomes</option>{["win", "loss", "breakeven", "open"].map((o) => <option key={o}>{o}</option>)}
            </select>
            <input className="input !w-48" placeholder="Search notes, model, emotion" value={fText} onChange={(e) => setFText(e.target.value)} />
          </div>
        </div>
      )}

      {error && <p className="text-bad">{error}</p>}
      {loading ? (
        <p className="text-muted">Loading...</p>
      ) : trades.length === 0 ? (
        <p className="text-muted">No trades logged yet.</p>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm min-w-[900px]">
            <thead>
              <tr className="text-left text-muted text-xs uppercase">
                <th className="pb-2 pr-3">Date</th>
                <th className="pb-2 pr-3">Pair</th>
                <th className="pb-2 pr-3">Dir</th>
                <th className="pb-2 pr-3">Session</th>
                <th className="pb-2 pr-3">Model</th>
                <th className="pb-2 pr-3">Risk %</th>
                <th className="pb-2 pr-3">R:R</th>
                <th className="pb-2 pr-3">Realized R</th>
                <th className="pb-2 pr-3">Outcome</th>
                <th className="pb-2 pr-3">Emotion</th>
                <th className="pb-2 pr-3">Plan?</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((t) => (
                <tr
                  key={t.id}
                  onClick={() => openEditForm(t)}
                  className="border-t border-line cursor-pointer hover:bg-ink transition-colors"
                  title="Click to edit"
                >
                  <td className="py-2 pr-3">{t.trade_date}</td>
                  <td className="py-2 pr-3">{t.pair}</td>
                  <td className="py-2 pr-3 capitalize">{t.direction}</td>
                  <td className="py-2 pr-3">{t.session}</td>
                  <td className="py-2 pr-3">{t.model}</td>
                  <td className="py-2 pr-3">{t.risk_percent}</td>
                  <td className="py-2 pr-3">{rr(t.planned_rr)}</td>
                  <td
                    className={`py-2 pr-3 ${
                      t.realized_r > 0 ? "text-good" : t.realized_r < 0 ? "text-bad" : ""
                    }`}
                  >
                    {rr(t.realized_r)}
                  </td>
                  <td className="py-2 pr-3 capitalize">{t.outcome}</td>
                  <td className="py-2 pr-3">{t.emotion_before}</td>
                  <td className={`py-2 pr-3 ${t.followed_plan ? "text-good" : "text-bad"}`}>{t.followed_plan ? "Yes" : "No"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}