import { useEffect, useState, useCallback } from "react";
import { Plug, ShieldAlert, CheckCircle2, XCircle, Plus, Trash2, Link2 } from "lucide-react";
import { brokerApi } from "../lib/terminalApi";

const money = (n, c = "") => (n == null ? "-" : `${Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${c}`);

export default function Broker() {
  const [st, setSt] = useState(null);
  const [err, setErr] = useState(""), [msg, setMsg] = useState("");
  const [form, setForm] = useState({ label: "", login: "", server: "", mode: "demo" });
  const [phrase, setPhrase] = useState({});

  const load = useCallback(() => brokerApi.status().then((s) => { setSt(s); setErr(""); }).catch((e) => setErr(e.message.includes("broker") ? "Run schema_broker.sql in Supabase first." : e.message)), []);
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, [load]);
  const act = (fn, ok) => async () => { try { setMsg(""); await fn(); if (ok) setMsg(ok); setErr(""); } catch (e) { setErr(e.message); } finally { load(); } };

  const b = st?.bridge;
  return (
    <div className="max-w-4xl space-y-6">
      <div>
        <h2 className="text-xl font-semibold flex items-center gap-2"><Plug size={20} className="text-accent" /> Broker</h2>
        <p className="text-sm text-muted">Link your MT5 account, then arm it to send Terminal orders to MT5. Every guardrail still runs first. Unarmed, the Terminal paper trades.</p>
      </div>

      <div className={`card flex items-start gap-3 ${b ? "" : "border-warn"}`}>
        {b ? <CheckCircle2 className="text-good shrink-0" size={20} /> : <XCircle className="text-warn shrink-0" size={20} />}
        <div className="text-sm">
          {b ? (<>
            <p className="font-medium">MT5 is connected through the bridge</p>
            <p className="text-muted">Logged in as <b className="text-body">{b.login}</b> on {b.server} · <span className={b.mode === "live" ? "text-bad font-semibold" : "text-good"}>{b.mode === "live" ? "REAL account" : "Demo account"}</span> · Balance {money(b.balance, b.currency)} · Equity {money(b.equity, b.currency)}</p>
            {!b.tradeAllowed && <p className="text-bad">AutoTrading is switched off in MT5. Press the AutoTrading button in the toolbar so orders can go through.</p>}
          </>) : (<>
            <p className="font-medium">The bridge is not reporting an MT5 account</p>
            <p className="text-muted">Start Discipline_Bridge.bat. It needs the v4 bridge file and MT5 must be logged in.</p>
          </>)}
        </div>
      </div>

      {st?.blocked && <div className="card border-bad text-sm text-bad flex gap-2"><ShieldAlert size={18} className="shrink-0" />{st.blocked}</div>}
      {st?.executing && <div className="card border-good text-sm text-good">Execution is ON. Orders from the Terminal are being sent to MT5.</div>}

      <div className="space-y-3">
        {(st?.accounts || []).length === 0 && <p className="text-sm text-muted">No account linked yet. Add the number you see at the top of your MT5 window.</p>}
        {(st?.accounts || []).map((a) => {
          const here = b && b.login === String(a.login);
          return (
            <div key={a.id} className={`card space-y-3 ${a.armed ? "border-good" : ""}`}>
              <div className="flex items-center gap-3 flex-wrap">
                <Link2 size={16} className="text-accent" />
                <b>{a.label}</b>
                <span className="text-muted text-sm">{a.login} · {a.server || "server not set"}</span>
                <span className={`text-xs px-2 py-0.5 rounded-full ${a.mode === "live" ? "bg-bad/20 text-bad" : "bg-accent/20 text-accent"}`}>{a.mode === "live" ? "LIVE" : "DEMO"}</span>
                {here ? <span className="text-xs text-good">MT5 is on this account</span> : <span className="text-xs text-warn">MT5 is not on this account</span>}
                <div className="ml-auto flex gap-2">
                  {a.armed
                    ? <button className="btn-secondary" onClick={act(() => brokerApi.arm(a.id, false), "Disarmed. The Terminal is back to paper trading.")}>Disarm</button>
                    : <button className="btn-primary" onClick={act(() => brokerApi.arm(a.id, true), "Armed. Orders now go to MT5.")}>Arm for trading</button>}
                  <button className="text-muted hover:text-bad" title="Remove" onClick={act(() => confirm("Remove this account from the app? (Your MT5 account is untouched.)") && brokerApi.remove(a.id))}><Trash2 size={16} /></button>
                </div>
              </div>
              {a.mode === "live" && (
                <div className="border-t border-line pt-3 text-sm space-y-2">
                  {a.live_unlocked ? (
                    <div className="flex items-center gap-3"><span className="text-bad font-medium">Live trading is UNLOCKED for this account.</span><button className="btn-secondary" onClick={act(() => brokerApi.lockLive(a.id), "Live locked again.")}>Lock</button></div>
                  ) : (<>
                    <p className="text-muted">Real money. Two locks must be open: this one, and <code>ALLOW_LIVE=1</code> in the bridge's .env file on your PC. Type <b>I TRADE LIVE</b> to unlock.</p>
                    <div className="flex gap-2"><input className="input !w-56" value={phrase[a.id] || ""} onChange={(e) => setPhrase({ ...phrase, [a.id]: e.target.value })} placeholder="I TRADE LIVE" /><button className="btn-secondary" onClick={act(() => brokerApi.unlockLive(a.id, phrase[a.id] || ""), "Unlocked.")}>Unlock live</button></div>
                  </>)}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <form className="card space-y-3" onSubmit={(e) => { e.preventDefault(); act(async () => { await brokerApi.add(form); setForm({ label: "", login: "", server: "", mode: "demo" }); }, "Account linked.")(); }}>
        <h3 className="font-medium flex items-center gap-2"><Plus size={16} /> Link an MT5 account</h3>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="label">Account number (login)</label><input className="input" inputMode="numeric" value={form.login} onChange={(e) => setForm({ ...form, login: e.target.value })} placeholder="e.g. 12345678" required /></div>
          <div><label className="label">Name</label><input className="input" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder="XM demo" /></div>
          <div><label className="label">Server</label><input className="input" value={form.server} onChange={(e) => setForm({ ...form, server: e.target.value })} placeholder="XMGlobal-MT5 3" /></div>
          <div><label className="label">Type</label><select className="input" value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}><option value="demo">Demo</option><option value="live">Live (real money)</option></select></div>
        </div>
        <button className="btn-primary">Link account</button>
        <p className="text-xs text-muted">Only the account number is stored. Your MT5 password never touches this app; you stay logged in inside MT5 itself.</p>
      </form>

      <div className="card text-sm text-muted space-y-1">
        <p className="font-medium text-body">How it stays safe</p>
        <p>1. Your guardrails and rules run on the server before anything is queued.</p>
        <p>2. The bridge on your PC only sends an order if MT5 is logged into the exact account you armed. It refuses stale orders (over 45 seconds old).</p>
        <p>3. Real-money accounts need both locks. Demo needs neither.</p>
        <p>4. Market orders only. Stop loss and take profit are placed on the broker, so they work even if the bridge stops.</p>
        <p>5. To switch accounts: close open positions, Disarm, log into the other account in MT5, then Arm it here.</p>
      </div>
      {err && <p className="text-bad text-sm">{err}</p>}
      {msg && <p className="text-good text-sm">{msg}</p>}
    </div>
  );
}
