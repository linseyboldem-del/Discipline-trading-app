import { useEffect, useMemo, useState } from "react";
import { terminalApi } from "../../lib/terminalApi";
import { entryFill, lotsForRisk, riskPerLot, fmtPrice, fmtMoney, snapToTick } from "../../lib/tradeMath";

const EXEC_NOTE = {
  paper: "\n\nPaper trade, no real money.",
  demo: "\n\nThis order will be SENT to your MT5 DEMO account.",
  live: "\n\nREAL MONEY: this order will be SENT to your LIVE MT5 account.",
};

export default function OrderTicket({ pair, quote, spec, account, criteriaDone, requireChecklist, prefill, atr, external, onDraft, onPlaced, notify }) {
  const [otype, setOtype] = useState("market");
  const [side, setSide] = useState("long");
  const [price, setPrice] = useState("");
  const [unit, setUnit] = useState("price");
  const [sl, setSl] = useState("");
  const [tp, setTp] = useState("");
  const [riskPct, setRiskPct] = useState("");
  const [lotsInput, setLotsInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState([]);

  useEffect(() => { if (account && riskPct === "") setRiskPct(String(account.maxRiskPct)); }, [account]);
  useEffect(() => { setSl(""); setTp(""); setPrice(""); setLotsInput(""); setBlocked([]); }, [pair]);
  useEffect(() => {
    if (!prefill || prefill.pair !== pair) return;
    setSide(prefill.direction); setUnit("price"); setOtype(prefill.orderType);
    setPrice(prefill.orderType === "market" ? "" : String(prefill.entry));
    setSl(String(prefill.sl)); setTp(String(prefill.tp)); setLotsInput("");
  }, [prefill]);

  // levels dragged on the chart come back here as plain prices
  useEffect(() => {
    if (!external || external.pair !== pair) return;
    setUnit("price");
    if (external.field === "sl") setSl(String(external.price));
    if (external.field === "tp") setTp(String(external.price));
    if (external.field === "entry") setPrice(String(external.price));
  }, [external]);

  const point = spec.tick_size;
  const long = side === "long";
  const entry = otype === "market" ? (quote ? entryFill(side, quote) : NaN) : Number(price);

  const toPrice = (val, isSl) => {
    const n = Number(val);
    if (val === "" || isNaN(n)) return null;
    if (unit === "price") return n;
    const dist = n * point;
    return isSl ? (long ? entry - dist : entry + dist) : (long ? entry + dist : entry - dist);
  };
  const slP = toPrice(sl, true), tpP = toPrice(tp, false);

  const calc = useMemo(() => {
    if (!account || !(entry > 0) || slP == null || !(Math.abs(entry - slP) > 0)) return null;
    const auto = lotsForRisk({ balance: account.balance, riskPct: Number(riskPct) || account.maxRiskPct, entry, sl: slP }, spec);
    const lots = lotsInput !== "" && Number(lotsInput) > 0 ? Number(lotsInput) : auto;
    const risk = lots * riskPerLot(entry, slP, spec);
    const rr = tpP != null ? Math.abs(tpP - entry) / Math.abs(entry - slP) : null;
    return { lots, risk, riskPct: (risk / account.balance) * 100, rr, auto };
  }, [account, entry, slP, tpP, riskPct, lotsInput, spec]);

  // tell the chart what to draw (draggable SL / TP / entry lines)
  useEffect(() => {
    const money = (p) => (p != null && calc ? calc.lots * riskPerLot(entry, p, spec) : null);
    onDraft?.(slP == null && tpP == null ? null : {
      pair, side, otype, entry: otype === "market" ? null : (price === "" ? null : Number(price)),
      sl: slP, tp: tpP, slMoney: money(slP), tpMoney: money(tpP), lots: calc?.lots ?? null, rr: calc?.rr ?? null, riskPct: calc?.riskPct ?? null,
    });
  }, [slP, tpP, side, otype, price, calc?.lots, calc?.rr, pair]);
  useEffect(() => () => onDraft?.(null), []);

  // clicking BUY / SELL with no stop yet drops a sensible default on the chart: ATR x1.5 stop, ~2.2R target
  function pickSide(next) {
    setSide(next);
    if (sl === "" && tp === "" && atr > 0) {
      const ref = otype === "market" ? (quote ? entryFill(next, quote) : NaN) : Number(price);
      if (!(ref > 0)) return;
      const d = atr * 1.5, dir = next === "long" ? 1 : -1;
      const round = (v) => Number(snapToTick(v, spec).toFixed(spec.digits));
      setUnit("price");
      setSl(String(round(ref - dir * d)));
      setTp(String(round(ref + dir * d * 2.2)));
    }
  }

  const problems = [];
  if (account && !account.tradingAllowed) problems.push(...account.violations);
  if (requireChecklist && !criteriaDone) problems.push("Tick every entry criterion in the Plan tab first");
  if (calc) {
    if (calc.riskPct > account.maxRiskPct + 1e-6) problems.push(`Risk ${calc.riskPct.toFixed(2)}% is above your ${account.maxRiskPct}% max`);
    if (calc.rr == null) problems.push("Add a take profit");
    else if (calc.rr + 1e-9 < account.minRR) problems.push(`R:R ${calc.rr.toFixed(2)} is below your ${account.minRR} minimum`);
  }
  const ready = !!calc && !!quote && !busy && problems.length === 0;
  const mode = account?.execution?.mode || "paper";
  const noQuoteMsg = !quote ? (spec.__missing ? "Waiting for contract specs from the bridge…" : "No live price for this instrument (market closed or bridge offline)") : null;

  async function submit() {
    const summary = `${long ? "BUY" : "SELL"} ${calc.lots} ${pair} (${otype}${otype === "market" ? "" : ` @ ${price}`})\nStop ${fmtPrice(slP, spec)}  Target ${fmtPrice(tpP, spec)}\nRisk ${fmtMoney(calc.risk)} (${calc.riskPct.toFixed(2)}%)  R:R ${calc.rr.toFixed(2)}${EXEC_NOTE[mode]}`;
    if (!window.confirm(summary)) return;
    if (mode === "live" && !window.confirm("LAST CHECK. This is a REAL-MONEY trade on your live account. Send it?")) return;
    setBusy(true); setBlocked([]);
    try {
      await terminalApi.placeOrder({
        pair, direction: side, orderType: otype, price: otype === "market" ? undefined : Number(price),
        stopLoss: Number(slP.toFixed(spec.digits)), takeProfit: Number(tpP.toFixed(spec.digits)),
        lots: calc.lots, checklistOk: criteriaDone, requireChecklist,
        signalId: prefill && prefill.pair === pair && prefill.signalId ? prefill.signalId : undefined,
      });
      notify(`${long ? "Buy" : "Sell"} ${calc.lots} ${pair} placed`, "good");
      setSl(""); setTp(""); setLotsInput("");
      onPlaced();
    } catch (e) {
      setBlocked(e.reasons?.length ? e.reasons : [e.message]);
    } finally { setBusy(false); }
  }

  return (
    <div className="tm-ticket">
      <div className="tm-seg">
        {["market", "limit", "stop"].map((t) => (
          <button key={t} className={otype === t ? "on" : ""} onClick={() => setOtype(t)}>{t[0].toUpperCase() + t.slice(1)}</button>
        ))}
      </div>

      <div className="tm-sides">
        <button className={`buy ${long ? "on" : ""}`} onClick={() => pickSide("long")}>
          <small>BUY</small><b>{quote ? fmtPrice(quote.ask, spec) : "—"}</b>
        </button>
        <button className={`sell ${!long ? "on" : ""}`} onClick={() => pickSide("short")}>
          <small>SELL</small><b>{quote ? fmtPrice(quote.bid, spec) : "—"}</b>
        </button>
      </div>

      {otype !== "market" && (
        <label className="tm-field"><span>{long ? "Buy" : "Sell"} {otype} price</span>
          <input type="number" step={spec.tick_size} value={price} onChange={(e) => setPrice(e.target.value)} placeholder="Entry price" />
        </label>
      )}

      <div className="tm-row between">
        <span className="tm-label">Levels in</span>
        <div className="tm-seg small">
          <button className={unit === "price" ? "on" : ""} onClick={() => setUnit("price")}>Price</button>
          <button className={unit === "points" ? "on" : ""} onClick={() => setUnit("points")}>Points</button>
        </div>
      </div>

      <label className="tm-field"><span>Stop loss <em>(required)</em></span>
        <input type="number" step={unit === "price" ? spec.tick_size : 1} value={sl} onChange={(e) => setSl(e.target.value)} placeholder={unit === "price" ? "Stop price" : "Points from entry"} />
      </label>
      <label className="tm-field"><span>Take profit</span>
        <input type="number" step={unit === "price" ? spec.tick_size : 1} value={tp} onChange={(e) => setTp(e.target.value)} placeholder={unit === "price" ? "Target price" : "Points from entry"} />
      </label>

      <div className="tm-two">
        <label className="tm-field"><span>Risk per trade %</span>
          <input type="number" step="0.1" value={riskPct} onChange={(e) => { setRiskPct(e.target.value); setLotsInput(""); }} />
          <div className="tm-chips">{[0.25, 0.5, 1, 2].filter((v) => !account || v <= account.maxRiskPct + 1e-9).map((v) => <button type="button" key={v} className={Number(riskPct) === v ? "on" : ""} onClick={() => { setRiskPct(String(v)); setLotsInput(""); }}>{v}%</button>)}</div>
        </label>
        <label className="tm-field"><span>Lots {calc && lotsInput === "" ? "(auto from risk %)" : "(manual)"}{lotsInput !== "" && <button type="button" className="tm-linkbtn" onClick={() => setLotsInput("")}> reset to auto</button>}</span>
          <input type="number" step={spec.volume_step} value={lotsInput !== "" ? lotsInput : calc ? calc.auto : ""} onChange={(e) => setLotsInput(e.target.value)} />
        </label>
      </div>

      <div className="tm-calc">
        <div><span>Risk</span><b>{calc ? `${fmtMoney(calc.risk)} · ${calc.riskPct.toFixed(2)}%` : "—"}</b></div>
        <div><span>Reward : Risk</span><b>{calc?.rr != null ? calc.rr.toFixed(2) : "—"}</b></div>
        <div><span>Entry</span><b>{isNaN(entry) ? "—" : fmtPrice(entry, spec)}</b></div>
      </div>

      {[...problems, ...blocked.filter((b) => !problems.includes(b))].length > 0 && calc && (
        <ul className="tm-problems">
          {[...new Set([...problems, ...blocked])].map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}
      {!calc && blocked.length > 0 && <ul className="tm-problems">{blocked.map((p) => <li key={p}>{p}</li>)}</ul>}

      {noQuoteMsg && <ul className="tm-problems"><li>{noQuoteMsg}</li></ul>}
      <button className={`tm-place ${long ? "buy" : "sell"} ${mode}`} disabled={!ready} onClick={submit}>
        {busy ? "Placing…" : `${mode === "paper" ? "Place" : mode === "demo" ? "Send to MT5 demo:" : "SEND LIVE:"} ${long ? "BUY" : "SELL"} ${otype === "market" ? "order" : otype}`}
      </button>
      <p className="tm-hint">Tip: click BUY or SELL to drop a stop and target on the chart, then drag the dashed lines. {mode === "paper" ? "Paper trading: nothing is sent to MT5. Arm an account on the Broker page to trade for real." : mode === "demo" ? `Orders go to MT5 demo ${account.execution.login}. Market orders only. SL and TP are set on the broker.` : `LIVE account ${account.execution.login}. Market orders only. Every guardrail still applies.`}</p>
    </div>
  );
}
