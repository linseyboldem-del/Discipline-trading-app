import { useEffect, useState } from "react";
import { supabase } from "../lib/supabaseClient";
import PairPicker from "../components/PairPicker";
import RecommendedPairs from "../components/RecommendedPairs";
import { useCatalog, resolveSymbol } from "../lib/useCatalog";

const defaultRules = {
  max_risk_percent: 1.0,
  daily_loss_limit_percent: 3.0,
  max_trades_per_day: 3,
  min_risk_reward: 2.0,
  allowed_sessions: ["london", "ny_am", "ny_pm"],
  require_htf_bias: true,
  require_liquidity_sweep: true,
  cooldown_minutes_after_loss: 30,
};

const defaultScannerConfig = {
  pairs: ["GOLD", "EURUSD", "GBPUSD", "US30Cash", "Nasdaq", "BTCUSD", "GER40Cash"],
  timeframes: ["D1", "H4", "M15"],
  min_grade_for_alert: "A",
  telegram_chat_id: "",
  telegram_enabled: false,
  scan_interval_minutes: 15,
};

const ALL_SESSIONS = ["asian", "london", "ny_am", "ny_pm", "other"];

export default function Settings() {
  const [rules, setRules] = useState(defaultRules);
  const [ruleId, setRuleId] = useState(null);
  const [scannerConfig, setScannerConfig] = useState(defaultScannerConfig);
  const [scannerExists, setScannerExists] = useState(false);
  const [scannerSaved, setScannerSaved] = useState(false);
  const [scannerError, setScannerError] = useState("");
  const { instruments, ready: catReady } = useCatalog();
  const [edgeData, setEdgeData] = useState({});
  const [entryMsg, setEntryMsg] = useState("");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      // limit(1): if duplicate rows ever exist, use the newest instead of failing with
      // "JSON object requested, multiple (or no) rows returned"
      const { data, error } = await supabase.from("rules").select("*").eq("user_id", user.id).order("updated_at", { ascending: false }).limit(1).maybeSingle();
      if (error) setError(error.message);
      if (data) {
        setRules(data);
        setRuleId(data.id);
      }

      const { data: scannerRow, error: scannerErr } = await supabase
        .from("scanner_config")
        .select("*")
        .eq("user_id", user.id)
        .limit(1)
        .maybeSingle();
      if (scannerErr) setScannerError(scannerErr.message);
      if (scannerRow) {
        setScannerConfig(scannerRow);
        setScannerExists(true);
      }

      try {
        const { data: ed } = await supabase.from("edge_settings").select("data").eq("user_id", user.id).maybeSingle();
        if (ed?.data) setEdgeData(ed.data);
      } catch { /* table not created yet */ }

      setLoading(false);
    })();
  }, []);

  // Where inside the FVG/order-block zone the limit order sits. Stored with the other trading settings and read by the scanner.
  async function saveEntryFrac(v, key = "entry_frac") {
    const next = { ...edgeData, [key]: v };
    setEdgeData(next); setEntryMsg("");
    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase.from("edge_settings").upsert({ user_id: user.id, data: next, updated_at: new Date().toISOString() });
    setEntryMsg(error ? (error.message.includes("edge_settings") ? "Run schema_edge.sql in Supabase first." : error.message) : "Saved. New signals use this from the next scan; signals already created keep their entry.");
  }

  function set(field, value) {
    setRules((r) => ({ ...r, [field]: value }));
    setSaved(false);
  }

  function toggleSession(s) {
    const has = rules.allowed_sessions.includes(s);
    set("allowed_sessions", has ? rules.allowed_sessions.filter((x) => x !== s) : [...rules.allowed_sessions, s]);
  }

  async function handleSave(e) {
    e.preventDefault();
    setError("");
    const {
      data: { user },
    } = await supabase.auth.getUser();

    const payload = { ...rules, user_id: user.id };
    delete payload.id;
    delete payload.updated_at;

    const { error } = ruleId
      ? await supabase.from("rules").update(payload).eq("id", ruleId)
      : await supabase.from("rules").insert(payload);

    if (error) setError(error.message);
    else setSaved(true);
  }

  function setScanner(field, value) {
    setScannerConfig((c) => ({ ...c, [field]: value }));
    setScannerSaved(false);
  }

  function togglePair(p) {
    const has = scannerConfig.pairs.includes(p);
    setScanner("pairs", has ? scannerConfig.pairs.filter((x) => x !== p) : [...scannerConfig.pairs, p]);
  }

  function addPair(sym) {
    if (sym && !scannerConfig.pairs.includes(sym)) setScanner("pairs", [...scannerConfig.pairs, sym]);
  }
  // symbols saved earlier that your broker does not have (e.g. XAUUSD on XM is called GOLD)
  const known = new Set(instruments.map((i) => i.symbol));
  const isBad = (p) => catReady && !known.has(p);
  const fixes = scannerConfig.pairs.map((p) => [p, isBad(p) ? resolveSymbol(p, instruments) : null]).filter(([, to]) => to);
  function fixNames() {
    const map = Object.fromEntries(fixes);
    const next = []; for (const p of scannerConfig.pairs) { const t = map[p] || p; if (!next.includes(t)) next.push(t); }
    setScanner("pairs", next);
  }
  function dropUnknown() { setScanner("pairs", scannerConfig.pairs.filter((p) => !isBad(p))); }

  function toggleTimeframe(tf) {
    const has = scannerConfig.timeframes.includes(tf);
    setScanner(
      "timeframes",
      has ? scannerConfig.timeframes.filter((x) => x !== tf) : [...scannerConfig.timeframes, tf]
    );
  }

  async function handleSaveScanner(e) {
    e.preventDefault();
    setScannerError("");
    const {
      data: { user },
    } = await supabase.auth.getUser();

    const payload = { ...scannerConfig, user_id: user.id };
    delete payload.updated_at;

    const { error } = scannerExists
      ? await supabase.from("scanner_config").update(payload).eq("user_id", user.id)
      : await supabase.from("scanner_config").insert(payload);

    if (error) setScannerError(error.message);
    else {
      setScannerSaved(true);
      setScannerExists(true);
    }
  }

  if (loading) return <p className="text-muted">Loading...</p>;

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h2 className="text-xl font-semibold">Rules & Settings</h2>
        <p className="text-sm text-muted">
          These are enforced by the pre-trade checklist. Set them once, honestly, before you're in a trade.
        </p>
      </div>

      <form onSubmit={handleSave} className="card space-y-5">
        <div className="grid grid-cols-2 gap-4">
          <Field label="Max risk per trade (%)">
            <input
              type="number"
              step="0.1"
              className="input"
              value={rules.max_risk_percent}
              onChange={(e) => set("max_risk_percent", Number(e.target.value))}
            />
          </Field>
          <Field label="Daily loss limit (R)">
            <input
              type="number"
              step="0.1"
              className="input"
              value={rules.daily_loss_limit_percent}
              onChange={(e) => set("daily_loss_limit_percent", Number(e.target.value))}
            />
          </Field>
          <Field label="Max trades per day">
            <input
              type="number"
              className="input"
              value={rules.max_trades_per_day}
              onChange={(e) => set("max_trades_per_day", Number(e.target.value))}
            />
          </Field>
          <Field label="Minimum R:R required">
            <input
              type="number"
              step="0.1"
              className="input"
              value={rules.min_risk_reward}
              onChange={(e) => set("min_risk_reward", Number(e.target.value))}
            />
          </Field>
          <Field label="Cooldown after a loss (minutes)">
            <input
              type="number"
              className="input"
              value={rules.cooldown_minutes_after_loss}
              onChange={(e) => set("cooldown_minutes_after_loss", Number(e.target.value))}
            />
          </Field>
        </div>

        <div>
          <label className="label">Allowed sessions</label>
          <div className="flex flex-wrap gap-3">
            {ALL_SESSIONS.map((s) => (
              <label key={s} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={rules.allowed_sessions.includes(s)}
                  onChange={() => toggleSession(s)}
                />
                {s}
              </label>
            ))}
          </div>
        </div>

        <div className="flex gap-6">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={rules.require_htf_bias}
              onChange={(e) => set("require_htf_bias", e.target.checked)}
            />
            Require HTF bias confirmation
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={rules.require_liquidity_sweep}
              onChange={(e) => set("require_liquidity_sweep", e.target.checked)}
            />
            Require liquidity sweep confirmation
          </label>
        </div>

        {error && <p className="text-bad text-sm">{error}</p>}
        {saved && <p className="text-good text-sm">Saved.</p>}

        <button type="submit" className="btn-primary">
          Save Rules
        </button>
      </form>

      <div>
        <h2 className="text-xl font-semibold">Scanner & Signals</h2>
        <p className="text-sm text-muted">
          Which pairs/timeframes the scanner watches, and how you're notified of Grade A setups.
        </p>
      </div>

      <form onSubmit={handleSaveScanner} className="card space-y-5">
        <div>
          <label className="label">Pairs to scan</label>
          <div className="flex flex-wrap gap-2 mb-2">
            {scannerConfig.pairs.map((p) => (
              <span key={p} title={isBad(p) ? "Your broker has no symbol with this name" : ""} className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-sm ${isBad(p) ? "border-bad text-bad" : "border-line"}`}>
                {p}{isBad(p) ? " ⚠" : ""}
                <button type="button" title="Remove" className="text-muted hover:text-bad" onClick={() => togglePair(p)}>×</button>
              </span>
            ))}
          </div>
          {(fixes.length > 0 || scannerConfig.pairs.some(isBad)) && (
            <div className="mb-3 p-3 rounded-lg border border-bad text-sm">
              <p className="text-bad">Some pairs do not exist on your broker, so the bridge cannot stream them: {scannerConfig.pairs.filter(isBad).join(", ")}.</p>
              <div className="flex gap-2 mt-2">
                {fixes.length > 0 && <button type="button" className="btn-secondary" onClick={fixNames}>Fix names ({fixes.map(([a, b]) => `${a} → ${b}`).join(", ")})</button>}
                <button type="button" className="btn-secondary" onClick={dropUnknown}>Remove unknown</button>
              </div>
            </div>
          )}
          <PairPicker onPick={addPair} exclude={scannerConfig.pairs} />
          <p className="text-xs text-muted mt-1">
            Search your broker's whole list and add any symbol (up to 40). Remember to press Save. The bridge starts streaming new pairs within a minute and backfills their history.
          </p>
          <details className="mt-3" open={scannerConfig.pairs.length < 10}>
            <summary className="cursor-pointer text-sm text-gold">Recommended pairs for more entry opportunities</summary>
            <div className="mt-3"><RecommendedPairs current={scannerConfig.pairs} onAdd={(syms) => setScanner("pairs", [...scannerConfig.pairs, ...syms])} /></div>
          </details>
        </div>

        <div>
          <label className="label">Signal profile</label>
          <select className="input max-w-xs" value={["strict", "balanced", "wide"].includes(edgeData.signal_profile) ? edgeData.signal_profile : "balanced"} onChange={(e) => saveEntryFrac(e.target.value, "signal_profile")}>
            <option value="strict">Strict (original)</option>
            <option value="balanced">Balanced: more setups, same scoring</option>
            <option value="wide">Wide: most setups, lowest bar</option>
          </select>
          <p className="text-xs text-muted mt-1">
            Balanced gives price a little longer to reclaim a sweep and shift structure, and also allows reversals against the Daily trend when H4 agrees (graded B at most). Wide goes further (graded C at most, minimum reward 1.5R). Every signal still shows its A/B/C grade and a counter-trend note, so you can filter by grade. Choose using Backtest → Audit all my scanner pairs, not by feel.
          </p>
        </div>

        <div>
          <label className="label">Active signal engine</label>
          <select className="input max-w-xs" value={["classic", "ematp", "donchian", "orb", "meanrev"].includes(edgeData.signal_engine) ? edgeData.signal_engine : "primary"} onChange={(e) => saveEntryFrac(e.target.value, "signal_engine")}>
            <option value="primary">Primary (default): sweep, shift, true ICT unicorn zone</option>
            <option value="ematp">EMA pullback: pullback to the H4 EMA20 with the Daily trend</option>
            <option value="donchian">Donchian breakout: H4 close beyond the 20-candle high/low with the Daily trend</option>
            <option value="orb">Opening-range breakout: first hour after the London / New York open</option><option value="meanrev">Mean reversion: fade an H4 Bollinger-band close when the Daily trend is flat</option>
            <option value="classic">Classic: the previous engine, frozen for comparison</option>
          </select>
          <p className="text-xs text-muted mt-1">
            All engines scan every pair and store their own signals (compare them on the Signals page and in Backtest). The active one sends Telegram alerts, gets the AI second opinion and shows on the Terminal chart. Primary is the redesigned engine and stays the default.
          </p>
        </div>

        <div>
          <label className="label">Entry placement</label>
          <select className="input max-w-xs" value={[0, 0.25, 0.5].includes(Number(edgeData.entry_frac)) && edgeData.entry_frac != null ? Number(edgeData.entry_frac) : 0.5} onChange={(e) => saveEntryFrac(Number(e.target.value))}>
            <option value={0.5}>Middle of the zone (default)</option>
            <option value={0.25}>Quarter into the zone</option>
            <option value={0}>Edge of the zone (fills most often)</option>
          </select>
          <p className="text-xs text-muted mt-1">
            Where the limit order sits inside the FVG / order block. Price often taps only the near edge and then runs to the target, so a middle entry never fills. The edge fills more often but risks a little more per trade for the same targets. Use Backtest → Compare entry placements to see which one pays best on your pairs.
          </p>
          {entryMsg && <p className="text-xs text-good mt-1">{entryMsg}</p>}
        </div>

        <div>
          <label className="label">Timeframes (HTF bias + entry)</label>
          <div className="flex flex-wrap gap-3">
            {["D1", "H4", "H1", "M15", "M5"].map((tf) => (
              <label key={tf} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={scannerConfig.timeframes.includes(tf)}
                  onChange={() => toggleTimeframe(tf)}
                />
                {tf}
              </label>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <Field label="Minimum grade for alerts">
            <select
              className="input"
              value={scannerConfig.min_grade_for_alert}
              onChange={(e) => setScanner("min_grade_for_alert", e.target.value)}
            >
              <option value="A">A only</option>
              <option value="B">B and above</option>
              <option value="C">C and above (noisy)</option>
            </select>
          </Field>
          <Field label="Scan interval (minutes)">
            <input
              type="number"
              className="input"
              value={scannerConfig.scan_interval_minutes}
              onChange={(e) => setScanner("scan_interval_minutes", Number(e.target.value))}
            />
          </Field>
        </div>

        <div>
          <label className="flex items-center gap-2 text-sm mb-2">
            <input
              type="checkbox"
              checked={scannerConfig.telegram_enabled}
              onChange={(e) => setScanner("telegram_enabled", e.target.checked)}
            />
            Send Grade A alerts to Telegram
          </label>
          <Field label="Telegram chat ID">
            <input
              className="input"
              placeholder="Message your bot once, then check /getUpdates for this"
              value={scannerConfig.telegram_chat_id || ""}
              onChange={(e) => setScanner("telegram_chat_id", e.target.value)}
            />
          </Field>
        </div>

        {scannerError && <p className="text-bad text-sm">{scannerError}</p>}
        {scannerSaved && <p className="text-good text-sm">Saved.</p>}

        <button type="submit" className="btn-primary">
          Save Scanner Settings
        </button>
      </form>
    </div>
  );
}

function Field({ label, children }) {
  return (
    <div>
      <label className="label">{label}</label>
      {children}
    </div>
  );
}