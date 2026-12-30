import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Lock, ShieldCheck, Plus, Trash2 } from "lucide-react";
import { supabase } from "../lib/supabaseClient";
import { terminalApi } from "../lib/terminalApi";

const DEFAULTS = {
  news_block_enabled: true, news_block_minutes: 30, news_impacts: ["high"],
  max_consecutive_losses: 2, weekly_loss_limit_percent: 6, windows: [],
  max_daily_profit_percent: 0, max_daily_profit_usd: 0, daily_loss_usd: 0, max_risk_usd: 0, hard_lock: false,
};
// "Apply recommended defaults" only fills the form. Nothing is enforced until you press Save.
const RECOMMENDED = { news_block_enabled: true, news_block_minutes: 30, news_impacts: ["high"], max_consecutive_losses: 2, weekly_loss_limit_percent: 6, max_daily_profit_percent: 3, hard_lock: true };

// shows what a dollar box means as a % of the account, and warns when it is tiny (people type 4 meaning 4%)
function UsdHint({ value, balance, minPct }) {
  const v = Number(value) || 0; if (!(v > 0)) return <p className="text-xs text-muted mt-1">0 = off.</p>;
  if (!(balance > 0)) return <p className="text-xs text-muted mt-1">${v} in dollars.</p>;
  const pct = (v / balance) * 100, tiny = pct < minPct;
  return <p className={`text-xs mt-1 ${tiny ? "text-bad" : "text-muted"}`}>${v} = {pct.toFixed(2)}% of your ${Math.round(balance).toLocaleString()} balance.{tiny ? ` That is very small: one normal trade would break it. Did you mean ${v}%? Percent limits are in Rules & Settings. Set this to 0 to switch it off.` : ""}</p>;
}

export default function Guardrails() {
  const [e, setE] = useState(DEFAULTS);
  const [account, setAccount] = useState(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      const { data, error } = await supabase.from("edge_settings").select("data").eq("user_id", user.id).maybeSingle();
      if (error) setErr(error.message.includes("edge_settings") ? "The new tables are missing. Run schema_edge.sql in Supabase (see the setup steps)." : error.message);
      if (data?.data) setE({ ...DEFAULTS, ...data.data });
      setLoading(false);
    })();
    terminalApi.account().then(setAccount).catch(() => {});
  }, []);

  const set = (k, v) => { setE((s) => ({ ...s, [k]: v })); setMsg(""); };
  const applyDefaults = () => { setE((x) => ({ ...x, ...RECOMMENDED })); setMsg("Recommended defaults filled in. Press Save to switch them on."); };
  const toggleImpact = (i) => set("news_impacts", e.news_impacts.includes(i) ? e.news_impacts.filter((x) => x !== i) : [...e.news_impacts, i]);

  async function save(ev) {
    ev.preventDefault(); setErr("");
    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase.from("edge_settings").upsert({ user_id: user.id, data: e, updated_at: new Date().toISOString() });
    if (error) setErr(error.message); else setMsg("Saved. The Terminal enforces this on the very next order.");
  }

  if (loading) return <p className="text-muted">Loading...</p>;
  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h2 className="text-xl font-semibold flex items-center gap-2"><Lock size={20} className="text-gold" /> Guardrails</h2>
        <p className="text-sm text-muted">Set them once, calmly. The Terminal blocks any order that breaks them, so you never have to win an argument with yourself mid-trade.</p>
      </div>

      {account && (
        <div className={`card flex items-start gap-3 ${account.tradingAllowed ? "" : "border-bad"}`}>
          <ShieldCheck className={account.tradingAllowed ? "text-good" : "text-bad"} size={20} />
          <div className="text-sm">
            <p className="font-medium">{account.tradingAllowed ? "Trading is open right now" : "Trading is locked right now"}</p>
            {(account.violations || []).map((v) => <p key={v} className="text-bad">{v}</p>)}
            {account.nextNews && <p className="text-muted">Next {account.nextNews.impact}-impact event: {account.nextNews.currency} {account.nextNews.title}, {new Date(account.nextNews.time).toLocaleString()}</p>}
          </div>
        </div>
      )}

      <form onSubmit={save} className="space-y-6">
        <div className="card space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="font-medium">Daily limits and hard lock</h3>
              <p className="text-sm text-muted">Leave a box at 0 to switch that limit off. When both a % and a $ are set, the lower one applies.</p>
            </div>
            <button type="button" className="btn-secondary text-sm whitespace-nowrap" onClick={applyDefaults}>Apply recommended defaults</button>
          </div>
          <div className="grid sm:grid-cols-2 gap-4">
            <div><label className="label">Daily profit stop (% of day's starting balance)</label><input type="number" min="0" step="0.5" className="input" value={e.max_daily_profit_percent} onChange={(x) => set("max_daily_profit_percent", Number(x.target.value))} /></div>
            <div><label className="label">Daily profit stop, in US DOLLARS ($, not %)</label><input type="number" min="0" step="1" className="input" value={e.max_daily_profit_usd} onChange={(x) => set("max_daily_profit_usd", Number(x.target.value))} /><UsdHint value={e.max_daily_profit_usd} balance={(account?.startBalance || account?.balance || 0)} minPct={0.5} /></div>
            <div><label className="label">Daily loss cap, in US DOLLARS ($, not %). The % limit is in Rules &amp; Settings</label><input type="number" min="0" step="1" className="input" value={e.daily_loss_usd} onChange={(x) => set("daily_loss_usd", Number(x.target.value))} /><UsdHint value={e.daily_loss_usd} balance={(account?.startBalance || account?.balance || 0)} minPct={0.5} /></div>
            <div><label className="label">Risk per trade cap, in US DOLLARS ($, not %). The % limit is in Rules &amp; Settings</label><input type="number" min="0" step="1" className="input" value={e.max_risk_usd} onChange={(x) => set("max_risk_usd", Number(x.target.value))} /><UsdHint value={e.max_risk_usd} balance={(account?.startBalance || account?.balance || 0)} minPct={0.1} /></div>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={!!e.hard_lock} onChange={(x) => set("hard_lock", x.target.checked)} />
            <span><b>Hard lock.</b> When you hit a limit (daily loss, profit stop, losses in a row, weekly loss, trade count) trading stays locked until tomorrow, even if you come here and raise the limit. News blocks and trading windows are not locked: they clear by themselves.</span>
          </label>
          {account?.lock && <p className="text-sm text-bad">Locked today: {account.lock.reason}</p>}
          <p className="text-xs text-muted">Profit stop: reaching the target ends the day. Taking the money and walking away is the discipline.</p>
        </div>

        <div className="card space-y-4">
          <h3 className="font-medium">News block</h3>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={e.news_block_enabled} onChange={(x) => set("news_block_enabled", x.target.checked)} /> Block orders around major economic news</label>
          <div className="grid grid-cols-2 gap-4">
            <div><label className="label">Minutes before and after</label><input type="number" min="0" className="input" value={e.news_block_minutes} onChange={(x) => set("news_block_minutes", Number(x.target.value))} /></div>
            <div><label className="label">Impact levels that block</label>
              <div className="flex gap-3 pt-2 text-sm">
                {["high", "medium", "low"].map((i) => <label key={i} className="flex items-center gap-1 capitalize"><input type="checkbox" checked={e.news_impacts.includes(i)} onChange={() => toggleImpact(i)} />{i}</label>)}
              </div>
            </div>
          </div>
          <p className="text-xs text-muted">Matches the event's currency to the instrument (EURUSD = EUR and USD, Gold and US indices = USD, GER40 = EUR). See the <Link to="/news" className="text-gold underline">News</Link> page.</p>
        </div>

        <div className="card space-y-4">
          <h3 className="font-medium">Trading windows</h3>
          <p className="text-sm text-muted">Only allow orders inside these hours (your profile time zone, Africa/Nairobi by default). Leave empty to trade any time your sessions allow.</p>
          {e.windows.map((w, i) => (
            <div key={i} className="flex items-center gap-2">
              <input type="time" className="input !w-36" value={w.start} onChange={(x) => set("windows", e.windows.map((q, j) => (j === i ? { ...q, start: x.target.value } : q)))} />
              <span className="text-muted">to</span>
              <input type="time" className="input !w-36" value={w.end} onChange={(x) => set("windows", e.windows.map((q, j) => (j === i ? { ...q, end: x.target.value } : q)))} />
              <button type="button" className="text-muted hover:text-bad" onClick={() => set("windows", e.windows.filter((_, j) => j !== i))}><Trash2 size={16} /></button>
            </div>
          ))}
          <button type="button" className="btn-secondary flex items-center gap-1 text-sm" onClick={() => set("windows", [...e.windows, { start: "10:00", end: "13:00" }])}><Plus size={14} /> Add a window</button>
          <p className="text-xs text-muted">Example for London and New York AM from Nairobi: 10:00-13:00 and 15:00-18:00.</p>
        </div>

        <div className="card space-y-4">
          <h3 className="font-medium">Stop-outs</h3>
          <div className="grid grid-cols-2 gap-4">
            <div><label className="label">Stop after this many losses in a row (0 = off)</label><input type="number" min="0" className="input" value={e.max_consecutive_losses} onChange={(x) => set("max_consecutive_losses", Number(x.target.value))} /></div>
            <div><label className="label">Weekly loss limit % (0 = off)</label><input type="number" min="0" step="0.5" className="input" value={e.weekly_loss_limit_percent} onChange={(x) => set("weekly_loss_limit_percent", Number(x.target.value))} /></div>
          </div>
        </div>

        <div className="card text-sm text-muted">
          Your core rules (risk per trade, daily loss limit, trades per day, minimum R:R, sessions, cooldown after a loss) live in <Link to="/settings" className="text-gold underline">Rules &amp; Settings</Link>.
        </div>

        {err && <p className="text-bad text-sm">{err}</p>}
        {msg && <p className="text-good text-sm">{msg}</p>}
        <button className="btn-primary">Save guardrails</button>
      </form>
    </div>
  );
}
