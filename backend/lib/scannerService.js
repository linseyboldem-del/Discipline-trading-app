const { supabaseAdmin } = require("../db/supabaseAdmin");
const { analyzePair, analyzeWith, profileOpts, ENGINES, ENGINE_MODEL } = require("./detection");
const { sendTelegramMessage, formatSignalMessage, formatFillMessage, formatOutcomeMessage } = require("./telegram");

async function loadCandles(pair, timeframe, limit = 150) {
  const { data, error } = await supabaseAdmin
    .from("market_candles")
    .select("candle_time, open, high, low, close, volume")
    .eq("pair", pair)
    .eq("timeframe", timeframe)
    .order("candle_time", { ascending: false })
    .limit(limit);

  if (error) throw new Error(error.message);
  return (data || [])
    .map((c) => ({
      time: c.candle_time,
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
      volume: c.volume,
    }))
    .reverse();
}

const { analyzeWithClaude, enabled: aiEnabled } = require("./aiAnalyst");
const News = require("./news");
const { evaluatePlan } = require("./detection/outcome");
// ENGINES (from ./detection): all run on every scan; settings pick which one alerts
const GRADE_RANK = { A: 3, B: 2, C: 1 };
const LIVE = new Set(["pending", "filled"]);

// Re-play every still-open signal against the candles that formed after it, and record how it ended.
async function trackOutcomes(userId, pair, entryCandles, config, cache) {
  const { data: open } = await supabaseAdmin.from("signals").select("*").eq("user_id", userId).eq("pair", pair).in("status", ["new", "acted_on"]).order("created_at", { ascending: false }).limit(60);
  for (const sig of open || []) {
    const plan = sig.reasoning?.plan; const lc = sig.reasoning?.lifecycle;
    // signals written by the old engine have no plan and often a target closer than the stop: retire them
    if (!plan && sig.status === "new") { await supabaseAdmin.from("signals").update({ status: "expired" }).eq("id", sig.id); continue; }
    if (!plan || !lc || !LIVE.has(lc.state === "active" ? "filled" : lc.state)) continue;
    // A MARKET-entry plan was entered at the close of the detection candle, so it is replayed from THAT candle as already filled.
    // (Replaying from the structure-shift candle would "fill" it earlier than it really was and could book a stop that never applied.)
    const isMkt = plan.entryType === "market" && Number(plan.detectedAt) > 0;
    const mss = isMkt ? Number(plan.detectedAt) : new Date(sig.candle_time).getTime();
    const ev = evaluatePlan({ direction: sig.direction, plan, mssTime: mss, candles: entryCandles.slice(0, -1), prefilled: isMkt });
    const prev = lc.state; const next = ev.state === "filled" ? "active" : ev.state;
    if (next === prev && ev.stage === lc.stage) continue;
    const lifecycle = { ...lc, state: next, stage: ev.stage ?? lc.stage ?? 0, filledAt: ev.filledAt ? new Date(ev.filledAt).toISOString() : lc.filledAt, closedAt: ev.closedAt ? new Date(ev.closedAt).toISOString() : undefined, resultR: ev.resultR, note: ev.reason };
    const closed = !["pending", "active"].includes(next);
    await supabaseAdmin.from("signals").update({ reasoning: { ...sig.reasoning, lifecycle }, ...(closed && sig.status === "new" ? { status: "expired" } : {}) }).eq("id", sig.id);
    if (next === "active" && prev === "pending") await notifyFill(config, sig, plan);
    if (closed && ev.resultR != null && lc.state !== next && config?.telegram_enabled && config.telegram_chat_id && sig.status === "acted_on") await sendTelegramMessage(config.telegram_chat_id, formatOutcomeMessage(sig, lifecycle));
  }
}
async function notifyFill(config, sig, plan) {
  if (!config?.telegram_enabled || !config.telegram_chat_id) return;
  if ((GRADE_RANK[sig.grade] || 0) < (GRADE_RANK[config.min_grade_for_alert] || 1)) return;
  await sendTelegramMessage(config.telegram_chat_id, formatFillMessage(sig, plan));
}

// "Entry placement" lives in the user's edge_settings JSON (Settings → Scanner): 0 = nearest zone edge, 0.25, 0.5 = middle
async function userEntryFrac(userId) {
  try { const r = await supabaseAdmin.from("edge_settings").select("data").eq("user_id", userId).maybeSingle(); const v = Number(r?.data?.data?.entry_frac); return r?.data?.data?.entry_frac != null && [0, 0.25, 0.5].includes(v) ? v : undefined; } catch { return undefined; }
}

// engine options for this user: signal profile (Settings) + entry placement
async function userEngineOpts(userId) {
  let prof = "balanced";
  try { const r = await supabaseAdmin.from("edge_settings").select("data").eq("user_id", userId).maybeSingle(); const v = r?.data?.data?.signal_profile; if (["strict", "balanced", "wide"].includes(v)) prof = v; } catch { /* default */ }
  const ef = await userEntryFrac(userId);
  return { ...profileOpts(prof), ...(ef != null ? { entryFrac: ef } : {}), _profile: prof };
}

// Which engine's signals drive alerts, the AI second opinion and the Terminal: "primary" (default), "silverbullet", "asian", "trendob" or "classic". All engines always run and are always stored, so they can be compared.
async function userActiveEngine(userId) {
  try { const r = await supabaseAdmin.from("edge_settings").select("data").eq("user_id", userId).maybeSingle(); const v = r?.data?.data?.signal_engine; return ENGINES.includes(v) ? v : "primary"; } catch { return "primary"; }
}

// Only one scan per user at a time: a slow scan (AI calls, cold database) must not overlap the next scheduled or manual one.
const scanning = new Map();
function runScanForUser(userId) {
  if (scanning.has(userId)) return scanning.get(userId);
  const p = runScanForUserInner(userId).finally(() => scanning.delete(userId));
  scanning.set(userId, p);
  return p;
}

async function runScanForUserInner(userId) {
  const { data: config, error: configErr } = await supabaseAdmin.from("scanner_config").select("*").eq("user_id", userId).maybeSingle();
  if (configErr) throw new Error(configErr.message);
  if (!config) throw new Error("No scanner_config found for this user. Set it up in Settings first.");

  const results = []; const engineOpts = await userEngineOpts(userId); const activeEngine = await userActiveEngine(userId);
  for (const pair of config.pairs) {
    const candlesByTimeframe = {};
    for (const tf of config.timeframes) candlesByTimeframe[tf] = await loadCandles(pair, tf, tf === "M15" || tf === "H1" || tf === "M5" ? 450 : tf === "H4" ? 160 : 70);
    const entryCandles = candlesByTimeframe.M15 || candlesByTimeframe.H1 || candlesByTimeframe.M5 || [];

    try { await trackOutcomes(userId, pair, entryCandles, config); } catch (e) { console.error(`[scanner] outcome tracking failed for ${pair}:`, e.message); }

    for (const engine of ENGINES) {       // both engines run and store their signals; only the ACTIVE one sends alerts and asks the AI
    const result = analyzeWith(engine, pair, candlesByTimeframe, engineOpts);
    if (engine === "primary") results.push(result);
    const isActive = engine === activeEngine;

    if (result.skipped) {
      // no rule-engine setup: in "every" mode the AI may still look at the chart on its own
      if (isActive && engine === "primary" && aiEnabled() && (process.env.AI_ANALYST_MODE || "candidate") === "every") {
        try { await analyzeWithClaude(userId, pair, candlesByTimeframe, { trigger: "scheduled", config }); } catch (e) { console.error(`[ai] ${pair}:`, e.message); }
      }
      continue;
    }

    const candleIso = new Date(result.candleTime).toISOString();
    // The same setup (same pair + same structure-shift candle) must stay ONE signal: levels are frozen at first detection.
    let exQ = supabaseAdmin.from("signals").select("id").eq("user_id", userId).eq("pair", result.pair).eq("candle_time", candleIso);
    exQ = engine === "classic" ? exQ.like("model", "classic_%") : ENGINE_MODEL[engine] ? exQ.eq("model", ENGINE_MODEL[engine]) : exQ.not("model", "like", "classic_%").not("model", "in", `(${Object.values(ENGINE_MODEL).join(",")})`);
    const { data: existing } = await exQ.limit(1);
    if (existing && existing.length) continue;

    // Event risk: a high-impact release for this instrument's currency within +-60 minutes
    let newsRisk = null;
    try { await News.ensure(); const hit = News.blocking(result.pair, Date.now(), 60)[0]; if (hit) newsRisk = { title: hit.title, currency: hit.currency, time: hit.time }; } catch { /* optional */ }
    result.reasoning = { ...result.reasoning, ...(newsRisk ? { newsRisk } : {}) };

    const { error: insertErr, data: inserted } = await supabaseAdmin.from("signals").insert({
      user_id: userId, pair: result.pair, direction: result.direction === "bullish" ? "long" : "short", grade: result.grade, model: result.model,
      htf_bias: result.htfBias, session: result.session, entry: result.entry, stop_loss: result.stopLoss, take_profit: result.takeProfit, planned_rr: result.plannedRR,
      confluences: result.confluences, reasoning: result.reasoning, candle_time: candleIso,
    }).select().maybeSingle();
    if (insertErr) { console.error(`Failed to insert signal for ${pair}:`, insertErr.message); continue; }

    // Second opinion from the AI (free provider), then record whether it AGREES with the rule engine
    const aiMode = process.env.AI_ANALYST_MODE || "candidate";
    if (isActive && aiEnabled() && aiMode !== "off" && GRADE_RANK[result.grade] >= 2) {
      try {
        const out = await analyzeWithClaude(userId, pair, candlesByTimeframe, { trigger: "candidate", config: null });
        const a = out?.analysis;
        if (a && a.status !== "error") {
          const agree = a.verdict === "none" ? "neutral" : (a.verdict === "long") === (result.direction === "bullish") ? "agree" : "disagree";
          result.reasoning = { ...result.reasoning, ai: { agreement: agree, verdict: a.verdict, confidence: a.confidence, status: a.status, summary: a.summary } };
          await supabaseAdmin.from("signals").update({ reasoning: result.reasoning }).eq("id", inserted.id);
        }
      } catch (e) { console.error(`[ai] ${pair}:`, e.message); }
    }
    result.reasoning = result.reasoning || {};

    const aiTag = result.reasoning.ai ? (result.reasoning.ai.agreement === "agree" ? `AI AGREES (${result.reasoning.ai.confidence}%)` : result.reasoning.ai.agreement === "disagree" ? "AI DISAGREES — be careful" : "AI: no clear view") : null;
    if (isActive && inserted && config.telegram_enabled && config.telegram_chat_id && (GRADE_RANK[inserted.grade] || 0) >= (GRADE_RANK[config.min_grade_for_alert] || 1)) {
      await sendTelegramMessage(config.telegram_chat_id, formatSignalMessage({ ...result, aiTag, newsRisk }));
      await supabaseAdmin.from("signals").update({ notified: true }).eq("id", inserted.id);
    }
    } // engine loop
  }
  lastScans.set(userId, { at: Date.now(), results: results.map((r) => ({ pair: r.pair, skipped: !!r.skipped, stale: !!r.stale, reason: r.reason || null, grade: r.grade || null, direction: r.direction || null, state: r.state || null, funnel: r.funnel || null })) });
  return results;
}
const lastScans = new Map();
const getLastScan = (userId) => lastScans.get(userId) || null;

module.exports = { runScanForUser, loadCandles, getLastScan, userEntryFrac, userEngineOpts, userActiveEngine };
