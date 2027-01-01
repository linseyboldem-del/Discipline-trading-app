import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, ChevronDown } from "lucide-react";
import { terminalApi, brokerApi } from "../lib/terminalApi";
import { useActiveEngine, engineOf } from "../lib/useEngine";
import { api } from "../lib/api";
import { fmtPrice } from "../lib/tradeMath";
import ChartPane from "../components/terminal/ChartPane";
import OrderTicket from "../components/terminal/OrderTicket";
import InstrumentPicker from "../components/terminal/InstrumentPicker";
import PositionsPanel from "../components/terminal/PositionsPanel";
import { PlanPanel, Watchlist, Alerts, DisciplinePanel, PLAN } from "../components/terminal/SidePanels";
import "../components/terminal/terminal.css";

const TF_LABEL = { M5: "5m", M15: "15m", H1: "1h", H4: "4h", D1: "D" };
const FALLBACK_SPEC = { tick_size: 0.01, tick_value: 1, digits: 2, volume_min: 0.01, volume_step: 0.01, volume_max: 50 };
const MISSING_SPEC = { ...FALLBACK_SPEC, __missing: true };
const today = () => new Date().toISOString().slice(0, 10);
const loadJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const saveJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };

export default function Terminal() {
  const [activeEngine] = useActiveEngine();
  const [boot, setBoot] = useState(null);
  const [pair, setPair] = useState(() => localStorage.getItem("term_pair") || "GOLD");
  const [tf, setTf] = useState(() => localStorage.getItem("term_tf") || "M15");
  const [view, setView] = useState("single");
  const [tab, setTab] = useState("order");
  const [quotes, setQuotes] = useState({});
  const [account, setAccount] = useState(null);
  const [open, setOpen] = useState([]);
  const [pending, setPending] = useState([]);
  const [closed, setClosed] = useState([]);
  const [signals, setSignals] = useState([]);
  const [aiPlans, setAiPlans] = useState({});
  const [prefill, setPrefill] = useState(null);
  const [toasts, setToasts] = useState([]);
  const [requireChecklist, setRequireChecklist] = useState(() => localStorage.getItem("term_req") !== "0");
  const [checks, setChecksState] = useState(PLAN.criteria.map(() => false));
  const [alerts, setAlertsState] = useState(() => loadJSON("term_alerts", []));
  const [srvAlerts, setSrvAlerts] = useState([]);
  const [alertMode, setAlertMode] = useState("local"); // "server" once the alerts table answers
  const [alertErr, setAlertErr] = useState("");
  const prevActive = useRef(null);
  const [fatal, setFatal] = useState(null);
  const [specs, setSpecs] = useState({});
  const [favs, setFavsState] = useState(() => loadJSON("term_favs", null));
  const [catalog, setCatalog] = useState({ instruments: [], counts: {}, ready: false });
  const [pickerOpen, setPickerOpen] = useState(false);
  const [draft, setDraft] = useState(null);
  const [external, setExternal] = useState(null);
  const [atr, setAtr] = useState(0);

  const notify = useCallback((msg, kind = "info") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, msg, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);
  const onError = useCallback((e) => notify(e.message || String(e), "bad"), [notify]);

  // ---- bootstrap -----------------------------------------------------------
  useEffect(() => {
    terminalApi.bootstrap().then((b) => {
      setBoot(b);
      setFavsState((f) => f || b.defaultPairs);
    }).catch((e) => setFatal(e.message));
    api.aiLatest().then((m) => setAiPlans(m || {})).catch(() => {});
    terminalApi.signals().then((s) => setSignals(Array.isArray(s) ? s : s.signals || [])).catch(() => {});
  }, []);

  const setFavs = (v) => { setFavsState(v); saveJSON("term_favs", v); };
  const toggleFav = (sym) => setFavs(favs.includes(sym) ? favs.filter((f) => f !== sym) : [...favs, sym]);
  useEffect(() => { localStorage.setItem("term_pair", pair); setDraft(null); setAtr(0); }, [pair]);

  // instrument catalog (everything the broker offers), refreshed until it arrives
  const loadCatalog = useCallback(async () => {
    try { setCatalog(await terminalApi.instruments()); } catch { /* retry */ }
  }, []);
  useEffect(() => {
    if (!boot) return;
    loadCatalog();
    const t = setInterval(loadCatalog, catalog.ready ? 120000 : 5000);
    return () => clearInterval(t);
  }, [boot, catalog.ready, loadCatalog]);
  useEffect(() => { localStorage.setItem("term_tf", tf); }, [tf]);
  useEffect(() => { localStorage.setItem("term_req", requireChecklist ? "1" : "0"); }, [requireChecklist]);

  // ---- per-pair, per-day checklist state ----------------------------------
  const checkKey = `term_checks_${today()}_${pair}`;
  useEffect(() => {
    const saved = loadJSON(checkKey, null);
    setChecksState(saved && saved.length === PLAN.criteria.length ? saved : PLAN.criteria.map(() => false));
  }, [checkKey]);
  const setChecks = (v) => { setChecksState(v); saveJSON(checkKey, v); };
  const criteriaDone = checks.every(Boolean);

  const setAlerts = (v) => { setAlertsState(v); saveJSON("term_alerts", v); };

  // ---- polling ------------------------------------------------------------
  const refreshPositions = useCallback(async () => {
    try {
      const [o, p, a] = await Promise.all([terminalApi.positions("open"), terminalApi.positions("pending"), terminalApi.account()]);
      setOpen(o.positions); setPending(p.positions); setAccount(a);
    } catch (e) { /* surfaced by the quotes poll status */ }
  }, []);
  const seenFail = useRef(new Set());
  useEffect(() => {
    const t = setInterval(async () => {
      try {
        const { positions } = await brokerApi.failed();
        for (const f of positions) if (f.relay_error && !seenFail.current.has(f.id)) { seenFail.current.add(f.id); notify(`MT5 did not take the ${f.pair} order: ${f.relay_error}`, "bad"); }
      } catch { /* ignore */ }
    }, 4000);
    return () => clearInterval(t);
  }, [notify]);
  const refreshClosed = useCallback(async () => {
    try { setClosed((await terminalApi.positions("closed")).positions); } catch { /* ignore */ }
  }, []);

  // everything we want prices for: favourites + current chart + open/pending positions
  const wanted = useMemo(() => {
    const set = new Set([pair, ...(favs || []), ...open.map((p) => p.pair), ...pending.map((p) => p.pair)]);
    return [...set].slice(0, 40);
  }, [pair, favs, open, pending]);
  const wantedKey = wanted.join(",");
  const wantedRef = useRef(wanted);
  wantedRef.current = wanted;

  useEffect(() => {
    if (!boot) return;
    let alive = true;
    const q = async () => {
      try {
        const r = await terminalApi.quotes(wantedRef.current);
        if (!alive) return;
        setQuotes(r.quotes);
        if (r.specs && Object.keys(r.specs).length) setSpecs((s) => ({ ...s, ...r.specs }));
      } catch { /* retry */ }
    };
    q(); refreshPositions(); refreshClosed();
    const t1 = setInterval(q, 1000);
    const t2 = setInterval(refreshPositions, 2000);
    const t3 = setInterval(refreshClosed, 6000);
    return () => { alive = false; clearInterval(t1); clearInterval(t2); clearInterval(t3); };
  }, [boot, refreshPositions, refreshClosed, wantedKey]);

  // ---- alerts -------------------------------------------------------------
  const loadAlerts = useCallback(async () => {
    try {
      const r = await terminalApi.alerts();
      setAlertMode("server"); setAlertErr("");
      const active = new Set(r.alerts.filter((a) => !a.fired_at).map((a) => a.id));
      if (prevActive.current) {
        for (const a of r.alerts) if (a.fired_at && prevActive.current.has(a.id)) {
          notify(`ALERT ${a.pair} ${a.dir} ${a.price}${a.note ? ` · ${a.note}` : ""}`, "warn");
          try { if (window.Notification?.permission === "granted") new Notification(`${a.pair} alert`, { body: `Price went ${a.dir} ${a.price}` }); } catch { /* ignore */ }
        }
      }
      prevActive.current = active;
      setSrvAlerts(r.alerts);
    } catch (e) { setAlertMode("local"); setAlertErr(/missing/i.test(e.message) ? "alerts table missing" : e.message); }
  }, [notify]);
  useEffect(() => { loadAlerts(); const t = setInterval(loadAlerts, 6000); return () => clearInterval(t); }, [loadAlerts]);
  const addAlert = async (a) => {
    if (alertMode === "server") { try { await terminalApi.addAlert(a); await loadAlerts(); } catch (e) { onError(e); } return; }
    setAlerts([...alerts, { id: Date.now(), pair: a.pair, price: a.price, dir: a.dir || "above", note: a.note, fired: false }]);
  };
  const removeAlert = async (id) => {
    if (alertMode === "server") { try { await terminalApi.removeAlert(id); await loadAlerts(); } catch (e) { onError(e); } return; }
    setAlerts(alerts.filter((x) => x.id !== id));
  };
  const alertsRef = useRef(alerts);
  alertsRef.current = alerts;
  useEffect(() => {
    if (alertMode === "server") return; // the server watches price now
    let changed = false;
    const next = alertsRef.current.map((a) => {
      const q = quotes[a.pair];
      if (a.fired || !q) return a;
      const hit = a.dir === "above" ? q.bid >= a.price : q.bid <= a.price;
      if (!hit) return a;
      changed = true;
      notify(`ALERT ${a.pair} ${a.dir} ${a.price}`, "warn");
      try { if (window.Notification?.permission === "granted") new Notification(`${a.pair} alert`, { body: `Price went ${a.dir} ${a.price}` }); } catch { /* ignore */ }
      return { ...a, fired: true };
    });
    if (changed) setAlerts(next);
  }, [quotes, alertMode]);
  const askNotifyPermission = () => { try { window.Notification?.requestPermission(); } catch { /* ignore */ } };

  // ---- derived ------------------------------------------------------------
  const spec = specs[pair] || MISSING_SPEC;
  const qState = quotes[pair]?.state || "none";
  const quote = qState === "live" && specs[pair] ? quotes[pair] : null;
  const pairPositions = useMemo(() => [...open, ...pending].filter((p) => p.pair === pair), [open, pending, pair]);
  // Only show a signal that is still tradeable: newest first, from the current engine (it has a plan), still waiting or live, with reward at least equal to risk.
  // every recent signal from the current engine for this pair (history stays visible as markers on the candles)
  const pairSignals = useMemo(() => signals.filter((s) => s.pair === pair && engineOf(s) === activeEngine && s.reasoning?.plan && !["invalidated", "missed"].includes(s.reasoning?.lifecycle?.state)).slice(0, 12), [signals, pair, activeEngine]);
  const signal = useMemo(() => {
    const ok = (s) => {
      if (s.pair !== pair || engineOf(s) !== activeEngine || s.status !== "new") return false;
      const st = s.reasoning?.lifecycle?.state;
      if (!s.reasoning?.plan || (st && !["pending", "active", "filled"].includes(st))) return false;
      const risk = Math.abs(Number(s.entry) - Number(s.stop_loss)), reward = Math.abs(Number(s.take_profit) - Number(s.entry));
      return risk > 0 && reward >= risk;
    };
    return signals.filter(ok).sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0] || null;
  }, [signals, pair, activeEngine]);
  // when no signal is still waiting, keep the levels of the newest finished one on the chart (dashed), so the entry line is never missing
  // the last finished signal stays on the chart as dashed lines, EXCEPT ones that never came to anything (expired, missed, invalidated, cancelled): those are removed
  const histSignal = useMemo(() => {
    if (signal) return null;
    const h = [...pairSignals].sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0] || null;
    return h && /expired|missed|invalidated|cancel+ed/i.test(String(h.reasoning?.lifecycle?.state || "")) ? null : h;
  }, [signal, pairSignals]);
  const anyLive = Object.values(quotes).some((q) => q.state === "live");
  const anyTick = Object.values(quotes).some((q) => q.state !== "none");

  // ---- actions ------------------------------------------------------------
  const run = (fn, ok) => async (...a) => { try { await fn(...a); if (ok) notify(ok, "good"); } catch (e) { onError(e); } finally { refreshPositions(); refreshClosed(); } };
  const doClose = run((id) => terminalApi.close(id), "Position closed");
  const doCloseAll = run(() => terminalApi.closeAll(), "All positions closed");
  const doCancel = run((id) => terminalApi.cancel(id), "Order cancelled");
  const doBreakeven = run((id) => terminalApi.breakeven(id), "Stop moved to breakeven");
  const doPartial = run((id) => terminalApi.partial(id, 0.5), "Closed 50%");
  const onDraftMove = useCallback((field, price, live) => { setExternal({ pair, field, price, n: live ? undefined : Date.now(), t: Math.random() }); }, [pair]);
  const onModify = async (id, patch) => { await terminalApi.modify(id, patch); await refreshPositions(); notify("Level updated", "good"); };
  const useInOrder = ({ side, entry, sl, tp }) => {
    const dec = (v) => Number(Number(v).toFixed(spec.digits));
    const long = side === "long";
    const orderType = !quote ? "limit" : Math.abs(entry - (long ? quote.ask : quote.bid)) < spec.tick_size * 10 ? "market" : (long ? entry < quote.ask : entry > quote.bid) ? "limit" : "stop";
    setPrefill({ pair, direction: side, entry: dec(entry), sl: dec(sl), tp: dec(tp), orderType, n: Date.now() });
    setTab("order");
    notify("Drawing sent to the order ticket. Check it, then place the order.", "good");
  };
  const loadSignal = () => {
    if (!signal) return;
    // the plan is a limit entry at the zone (or a market entry when price already touched it) (the ticket never places anything by itself)
    setPrefill({ pair, direction: signal.direction, entry: Number(signal.entry), sl: Number(signal.stop_loss), tp: Number(signal.take_profit), orderType: signal.reasoning?.plan?.entryType === "market" ? "market" : "limit", signalId: signal.id, n: Date.now() });
    setTab("order");
  };
  // Arrived from the Signals page with "Load in Terminal": fill the order ticket, but do NOT place it.
  useEffect(() => {
    let raw = null; try { raw = localStorage.getItem("term_load_signal"); localStorage.removeItem("term_load_signal"); } catch { /* ignore */ }
    if (!raw) return;
    let s; try { s = JSON.parse(raw); } catch { return; }
    if (!s || !s.pair || Date.now() - (s.t || 0) > 5 * 60 * 1000) return;
    setPair(s.pair); setTab("order");
    setPrefill({ pair: s.pair, direction: s.direction, entry: Number(s.entry), sl: Number(s.sl), tp: Number(s.tp), orderType: s.orderType === "market" ? "market" : "limit", signalId: s.id, n: Date.now() });
    const done = s.state && !["pending", "active", "filled"].includes(s.state);
    notify(done ? `This ${s.pair} signal already ended (${s.state}). Values are loaded for reference only.` : `${s.pair} ${s.direction === "long" ? "BUY" : "SELL"} limit loaded: entry ${s.entry}, SL ${s.sl}, TP ${s.tp}. Edit anything, then press Place order. Nothing has been placed.`, done ? "info" : "good");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (fatal) return <div className="tm-root"><div className="tm-fatal">Could not load the Terminal: {fatal}<br /><br />Did you run <code>schema_terminal.sql</code> and deploy the new backend?<br /><Link to="/" className="tm-link">Back to the app</Link></div></div>;
  if (!boot) return <div className="tm-root"><div className="tm-fatal">Loading terminal…</div></div>;

  return (
    <div className="tm-root">
      <header className="tm-top">
        <Link to="/" className="tm-back"><ArrowLeft size={14} /> App</Link>
        <Link to="/replay" className="tm-back" title="Replay past candles bar by bar and practise trades">⏪ Bar replay</Link>
        <button className="tm-instbtn" onClick={() => { setPickerOpen(true); loadCatalog(); }} title="Search all instruments (forex, indices, metals, crypto, stocks)">
          {pair} <ChevronDown size={14} />
        </button>
        <div className="tm-tabs inline">
          {boot.timeframes.slice().reverse().map((t) => (
            <button key={t} className={tf === t ? "on" : ""} onClick={() => setTf(t)}>{TF_LABEL[t]}</button>
          ))}
        </div>
        <div className="tm-tabs inline">
          <button className={view === "single" ? "on" : ""} onClick={() => setView("single")}>Chart</button>
          <button className={view === "grid" ? "on" : ""} onClick={() => setView("grid")}>All pairs</button>
        </div>
        <div className="tm-quote">
          {quote ? <><span className="down">{fmtPrice(quote.bid, spec)}</span><span className="tm-muted"> / </span><span className="up">{fmtPrice(quote.ask, spec)}</span></> : quotes[pair] && specs[pair] ? <span className="tm-muted">last {fmtPrice(quotes[pair].bid, spec)}</span> : <span className="tm-muted">—</span>}
        </div>
        <span className={`tm-pill ${qState === "live" ? "live" : qState === "closed" ? "closed" : "off"}`}>
          {qState === "live" ? "Live" : qState === "closed" ? "Market closed" : "No price"}
        </span>
        <div className="tm-status" title={anyTick ? "Bridge is connected" : "Start the Discipline Bridge on your Desktop"}>
          <i className={`dot ${anyTick ? "on" : "off"}`} /> {anyTick ? "Bridge connected" : "Bridge offline"}
        </div>
        {account?.execution && (
          <Link to="/broker" className={`tm-exec ${account.execution.mode}`} title="Open the Broker page">
            {account.execution.mode === "paper" ? "PAPER" : `MT5 ${account.execution.mode.toUpperCase()} · ${account.execution.login}`}
          </Link>
        )}
        {account && (
          <div className={`tm-badge ${account.tradingAllowed ? "ok" : "bad"}`}>
            {account.tradingAllowed ? "Trading open · No violations" : account.violations[0]}
          </div>
        )}
      </header>

      <div className="tm-body">
        <div className="tm-main">
          <div className={`tm-session ${account && !account.tradingAllowed ? "locked" : criteriaDone ? "ready" : "wait"}`}>
            {account && !account.tradingAllowed
              ? <>Trading locked: {account.violations[0]}</>
              : criteriaDone
                ? <>Session ready: pre-trade checklist complete for {pair}. Trade your plan.</>
                : <>Pre-trade checklist {checks.filter(Boolean).length}/{PLAN.criteria.length} for {pair}. <button className="tm-link" onClick={() => setTab("plan")}>Open the plan</button></>}
            {account && <span className="tm-sess-r">Risk {account.maxRiskPct}% per trade · min R:R {account.minRR} · trades {account.tradesUsed}/{account.maxTrades}</span>}
          </div>
          <div className="tm-chartarea">
            {view === "single" && <div className="tm-axisnote">Chart time = your local time</div>}
            {view === "single" ? (
              <ChartPane key={`${pair}`} pair={pair} timeframe={tf} quote={quote} spec={spec} positions={pairPositions} signal={signal} pairSignals={pairSignals} histSignal={histSignal} ai={aiPlans[pair] || null} draft={draft} interactive tools onUseInOrder={useInOrder} onModify={onModify} onDraftMove={onDraftMove} onAtr={setAtr} onError={onError} />
            ) : (
              <div className="tm-grid">
                {(favs || boot.defaultPairs).slice(0, 24).map((p) => {
                  const q = quotes[p] && quotes[p].state === "live" && specs[p] ? quotes[p] : null;
                  return (
                    <div key={p} className="tm-cell" onClick={() => { setPair(p); setView("single"); }}>
                      <div className="tm-cell-head"><b>{p}</b><span>{q ? fmtPrice(q.bid, specs[p]) : quotes[p]?.state === "closed" ? "closed" : "—"}</span></div>
                      <ChartPane pair={p} timeframe={tf} quote={q} spec={specs[p] || MISSING_SPEC} positions={[...open, ...pending].filter((x) => x.pair === p)} compact />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          <PositionsPanel account={account} open={open} pending={pending} closed={closed} quotes={quotes} specs={specs}
            onClose={doClose} onCloseAll={doCloseAll} onBreakeven={doBreakeven} onPartial={doPartial} onCancel={doCancel} onSelect={(p) => { setPair(p); setView("single"); }} />
        </div>

        <aside className="tm-side">
          <DisciplinePanel account={account} />
          <div className="tm-tabs">
            {[["order", "Order"], ["plan", `Plan ${checks.filter(Boolean).length}/${PLAN.criteria.length}`], ["watch", "Watchlist"], ["alerts", "Alerts"]].map(([k, l]) => (
              <button key={k} className={tab === k ? "on" : ""} onClick={() => { setTab(k); if (k === "alerts") askNotifyPermission(); }}>{l}</button>
            ))}
          </div>
          <div className="tm-side-body">
            {tab === "order" && (
              <>
                <OrderTicket pair={pair} quote={quote} spec={spec} account={account} criteriaDone={criteriaDone} requireChecklist={requireChecklist}
                  prefill={prefill} atr={atr} external={external} onDraft={setDraft} onPlaced={() => { setPrefill(null); refreshPositions(); }} notify={notify} />
                <label className="tm-check pad">
                  <input type="checkbox" checked={requireChecklist} onChange={(e) => setRequireChecklist(e.target.checked)} />
                  <span>Require the Plan checklist before an order</span>
                </label>
              </>
            )}
            {tab === "plan" && <PlanPanel pair={pair} checks={checks} setChecks={setChecks} signal={signal} onLoadSignal={loadSignal} />}
            {tab === "watch" && <Watchlist pairs={favs || boot.defaultPairs} quotes={quotes} specs={specs} pair={pair} onSelect={setPair} onRemove={(p) => setFavs(favs.filter((f) => f !== p))} onAdd={() => setPickerOpen(true)} />}
            {tab === "alerts" && <Alerts pair={pair} quote={quote} spec={spec} alerts={alertMode === "server" ? srvAlerts : alerts} onAdd={addAlert} onRemove={removeAlert} mode={alertMode} error={alertErr} />}
          </div>
        </aside>
      </div>

      {pickerOpen && <InstrumentPicker bridge={catalog.bridge} instruments={catalog.instruments} counts={catalog.counts} ready={catalog.ready} favs={favs || []} onToggleFav={toggleFav} onPick={(s) => { setPair(s); setView("single"); }} onClose={() => setPickerOpen(false)} current={pair} />}
      <div className="tm-toasts">{toasts.map((t) => <div key={t.id} className={`tm-toast ${t.kind}`}>{t.msg}</div>)}</div>
    </div>
  );
}
