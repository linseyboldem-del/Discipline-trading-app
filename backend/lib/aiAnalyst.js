// AI chart analyst. The server sends Claude a compact, structured picture of the chart (closed candles on D1/H4/M15,
// ATR, EMA50, key liquidity levels, and what the rule engine sees) and asks for ONE trade plan as strict JSON.
// The reply is never trusted: every number is re-checked against hard rules, and failures are stored as "rejected".
const llm = require("./llm");
const { supabaseAdmin } = require("../db/supabaseAdmin");
const { atrSeries, pivots, biasOf, analyze } = require("./detection/engine");
const { getSessionFromServerTime } = require("./detection/killzone");
const { sendTelegramMessage } = require("./telegram");

const MAX_PER_DAY = Number(process.env.AI_MAX_CALLS_PER_DAY) || 40;
const r5 = (x) => (x == null ? null : Number(Number(x).toPrecision(7)));
const tms = (t) => (typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : Date.parse(t));
const iso = (t) => new Date(tms(t)).toISOString().slice(0, 16).replace("T", " ");
const enabled = () => llm.available();

function ema(vals, n) { if (vals.length < n) return null; const k = 2 / (n + 1); let e = vals.slice(0, n).reduce((a, b) => a + b, 0) / n; for (let i = n; i < vals.length; i++) e = vals[i] * k + e * (1 - k); return e; }
let lastCallAt = 0; // free tiers also cap tokens PER MINUTE, so analyses are spaced apart
let coolUntil = 0; // after a quota/rate-limit error, stop calling for a while so the free quota can recover
const rows = (c, n) => c.slice(-n).map((x) => `${iso(x.time)} ${r5(x.open)} ${r5(x.high)} ${r5(x.low)} ${r5(x.close)}`).join("\n");

function levels(c, atr) {
  const p = pivots(c, 3), out = [];
  for (const h of p.hi.slice(-6)) if (c.slice(h.i + 1).every((x) => x.close <= h.price)) out.push({ side: "buy-side (above price)", price: r5(h.price), kind: "unswept swing high", at: iso(c[h.i].time) });
  for (const l of p.lo.slice(-6)) if (c.slice(l.i + 1).every((x) => x.close >= l.price)) out.push({ side: "sell-side (below price)", price: r5(l.price), kind: "unswept swing low", at: iso(c[l.i].time) });
  return out;
}

function buildContext(pair, tf, engineOpts = {}) {
  const entryKey = tf.M15 ? "M15" : tf.H1 ? "H1" : "M5", raw = tf[entryKey] || [];
  if (raw.length < 80) throw new Error("Not enough candle history for the AI analyst (need 80+ entry candles).");
  const c = raw.slice(0, -1), d1 = tf.D1?.length > 12 ? tf.D1.slice(0, -1) : null, h4 = tf.H4?.length > 30 ? tf.H4.slice(0, -1) : null;
  const atr = atrSeries(c), A = atr[atr.length - 1], last = c[c.length - 1];
  const info = (arr, k) => (arr ? { ...biasOf(arr, k), ema50: r5(ema(arr.map((x) => x.close), 50)) } : null);
  const engine = analyze(pair, tf, engineOpts);
  const lines = [];
  lines.push(`PAIR: ${pair}   ENTRY TIMEFRAME: ${entryKey}   LAST CLOSED CANDLE: ${iso(last.time)} (broker server time)   LAST CLOSE: ${r5(last.close)}`);
  lines.push(`ENTRY-TF ATR(14): ${r5(A)}   SESSION NOW: ${getSessionFromServerTime(new Date(tms(last.time)))}`);
  if (d1) { const b = info(d1, 2); lines.push(`\nDAILY: structure=${b.structure}, EMA50=${b.ema50}, close=${r5(d1[d1.length - 1].close)}. Previous day high ${r5(d1[d1.length - 1].high)} low ${r5(d1[d1.length - 1].low)}`); }
  if (h4) { const b = info(h4, 3); lines.push(`H4: structure=${b.structure}, EMA50=${b.ema50}, close=${r5(h4[h4.length - 1].close)}`); const w = h4.slice(-60); lines.push(`H4 dealing range (last 60 bars): high ${r5(Math.max(...w.map((x) => x.high)))} low ${r5(Math.min(...w.map((x) => x.low)))}`); }
  lines.push(`\nUNSWEPT LIQUIDITY on ${entryKey} (swing highs/lows nobody has closed through):\n${levels(c, A).map((l) => `${l.side} ${l.price} (${l.kind}, ${l.at})`).join("\n") || "none"}`);
  if (d1) lines.push(`\nDAILY candles (time open high low close), last 8:\n${rows(d1, 8)}`);
  if (h4) lines.push(`\nH4 candles, last 16:\n${rows(h4, 16)}`);
  lines.push(`\n${entryKey} candles, last 60 (oldest first, all CLOSED):\n${rows(c, 60)}`);
  lines.push(`\nRULE ENGINE (independent mechanical model: sweep -> structure shift -> zone):`);
  lines.push(engine.skipped ? `no valid setup. Reason: ${engine.reason}` : `${engine.direction} setup, grade ${engine.grade}: limit entry ${engine.entry}, SL ${engine.stopLoss}, TP2 ${engine.takeProfit}, RR ${engine.plannedRR}, state ${engine.state}. ${engine.reasoning.gradeExplanation}`);
  return { text: lines.join("\n"), A, last, entryKey, engine, price: last.close };
}

const SYSTEM = `You are a disciplined institutional price-action analyst (ICT / smart-money concepts) reviewing a forex/gold chart for a retail trader's personal trading platform.
You are given closed candles only (never the forming candle), higher-timeframe context, unswept liquidity levels, and the output of a separate mechanical rule engine. Use them as inputs, not as orders: agree or disagree on your own reasoning.

Method: 1) Higher-timeframe bias (Daily + H4 structure, premium/discount of the H4 range). 2) Where is resting liquidity, and has any been swept recently? 3) Has structure shifted after a sweep, with displacement? 4) Is there an unmitigated FVG / order block (point of interest) to enter from? 5) Where is the next liquidity target?
Rules: Prefer trades WITH the Daily trend. Entry is a limit order at the point of interest unless price is already in it. Stop goes beyond the structural invalidation (sweep wick or zone edge) with an ATR buffer. Minimum 2R to the main target (tp2). It is completely valid, and often correct, to say there is NO TRADE. Never invent prices: every level must come from the data given or be derived from it by an ATR multiple. Do not chase price that has already run.

Reply with ONLY one JSON object, no markdown, no commentary, exactly these keys:
{"verdict":"long"|"short"|"none","confidence":0-100,"bias":"bullish"|"bearish"|"neutral","summary":"2-3 sentences, plain English","entry":number|null,"entry_type":"limit"|"market"|null,"stop_loss":number|null,"tp1":number|null,"tp2":number|null,"tp3":number|null,"zone":[low,high]|null,"invalidation":"what would make this idea wrong","wait_for":"what you need to see next if verdict is none or the entry is pending","key_levels":["short strings"],"agrees_with_rule_engine":true|false|null}`;

// hard checks - Claude's numbers must pass these or the analysis is stored as rejected, never alerted
function validate(j, ctx) {
  const A = ctx.A, px = ctx.price, errs = [];
  if (!["long", "short", "none"].includes(j.verdict)) return "verdict must be long, short or none";
  if (j.verdict === "none") return null;
  const dir = j.verdict === "long" ? 1 : -1;
  const n = (v) => typeof v === "number" && isFinite(v);
  for (const k of ["entry", "stop_loss", "tp1", "tp2"]) if (!n(j[k])) errs.push(`${k} missing`);
  if (errs.length) return errs.join(", ");
  const { entry, stop_loss: sl, tp1, tp2, tp3 } = j, risk = (entry - sl) * dir;
  if (risk <= 0) return "stop loss is on the wrong side of entry";
  if (risk < 0.5 * A) return `stop is too tight (${(risk / A).toFixed(2)} ATR, minimum 0.5)`;
  if (risk > 4 * A) return `stop is too wide (${(risk / A).toFixed(1)} ATR, maximum 4)`;
  if (!((tp1 - entry) * dir > 0 && (tp2 - tp1) * dir > 0)) return "targets are not ordered beyond entry (tp1 before tp2)";
  if (n(tp3) && (tp3 - tp2) * dir <= 0) return "tp3 is not beyond tp2";
  const rr = ((tp2 - entry) * dir) / risk;
  if (rr < 2) return `tp2 gives only ${rr.toFixed(2)}R (minimum 2R)`;
  if (rr > 12) return `tp2 at ${rr.toFixed(1)}R is unrealistic`;
  if (Math.abs(entry - px) > 5 * A) return "entry is more than 5 ATR from the current price";
  if (j.entry_type === "limit" && (entry - px) * dir > 0.15 * A) return `a ${j.verdict} limit must sit at or below price (long) / above price (short)`;
  if ((sl - px) * dir > 0) return "stop is already beyond the current price";
  return null;
}
function parseJson(text) {
  let t = String(text).replace(/```(?:json)?/gi, "");
  const a = t.indexOf("{"); if (a < 0) throw new Error("The AI did not return valid JSON");
  t = t.slice(a);
  const b = t.lastIndexOf("}");
  if (b > 0) { try { return JSON.parse(t.slice(0, b + 1)); } catch { /* maybe truncated: repair below */ } }
  // truncated answer (free models stop mid-way): keep every complete top-level key and close the object
  let depth = 0, inStr = false, esc = false, lastComma = -1;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true; else if (c === "{" || c === "[") depth++; else if (c === "}" || c === "]") depth--; else if (c === "," && depth === 1) lastComma = i;
  }
  if (lastComma > 0) { try { return JSON.parse(t.slice(0, lastComma) + "}"); } catch { /* fall through */ } }
  throw new Error("The AI did not return valid JSON");
}

async function callsToday(userId) {
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { count } = await supabaseAdmin.from("ai_analyses").select("id", { count: "exact", head: true }).eq("user_id", userId).gte("created_at", since).neq("status", "error");
  return count || 0;
}

async function analyzeWithClaude(userId, pair, candlesByTf, { trigger = "manual", config = null, force = false } = {}) {
  if (!enabled()) throw new Error("No AI key is set on the server. Add GEMINI_API_KEY or GROQ_API_KEY (both free) in Render → Environment.");
  let engineOpts = {}; try { engineOpts = await require("./scannerService").userEngineOpts(userId); } catch { /* default profile */ }
  const ctx = buildContext(pair, candlesByTf, engineOpts), candleIso = new Date(tms(ctx.last.time)).toISOString();
  if (ctx.engine?.stale) return { skipped: true, reason: ctx.engine.reason }; // weekend / bridge stopped: analysing old candles would mislead
  if (!force) {
    const { data: dup } = await supabaseAdmin.from("ai_analyses").select("id").eq("user_id", userId).eq("pair", pair).eq("candle_time", candleIso).neq("status", "error").limit(1);
    if (dup?.length) return { skipped: true, reason: "this candle was already analysed" };
  }
  if (Date.now() < coolUntil) return { skipped: true, reason: `free AI quota is cooling down — retry in about ${Math.ceil((coolUntil - Date.now()) / 60000)} min` };
  if ((await callsToday(userId)) >= MAX_PER_DAY) return { skipped: true, reason: `daily AI limit reached (${MAX_PER_DAY} analyses / 24h)` };

  const row = { user_id: userId, pair, candle_time: candleIso, trigger, model: llm.info().model };
  let j, usage = {};
  try {
    const gap = 15000 - (Date.now() - lastCallAt); if (gap > 0) await new Promise((r) => setTimeout(r, gap));
    lastCallAt = Date.now();
    let out;
    for (let attempt = 0; attempt < 2; attempt++) {          // a free model sometimes cuts its answer short: ask once more, with more room
      out = await llm.complete({ system: SYSTEM, user: ctx.text, maxTokens: attempt ? 2400 : 1200 });
      try { j = parseJson(out.text); break; } catch (pe) { if (attempt) throw pe; await new Promise((r) => setTimeout(r, 4000)); }
    }
    usage = { input_tokens: out.usage?.input, output_tokens: out.usage?.output };
    row.model = out.model;
  } catch (e) {
    if (/quota|rate limit|429/i.test(e.message)) { coolUntil = Date.now() + 10 * 60 * 1000; throw e; } // not stored: it is not an analysis result
    await supabaseAdmin.from("ai_analyses").insert({ ...row, verdict: "none", status: "error", reject_reason: String(e.message || e).slice(0, 300) });
    throw e;
  }
  const bad = validate(j, ctx);
  const verdict = ["long", "short", "none"].includes(j.verdict) ? j.verdict : "none";
  const status = bad ? "rejected" : verdict === "none" ? "no_trade" : "valid";
  const rr = !bad && verdict !== "none" ? Number(((((j.tp2 - j.entry) * (verdict === "long" ? 1 : -1)) / Math.abs(j.entry - j.stop_loss))).toFixed(2)) : null;
  const rec = {
    ...row, verdict, status, confidence: Math.max(0, Math.min(100, Math.round(Number(j.confidence) || 0))), bias: j.bias || null,
    entry: verdict === "none" ? null : j.entry, stop_loss: verdict === "none" ? null : j.stop_loss, tp1: verdict === "none" ? null : j.tp1, tp2: verdict === "none" ? null : j.tp2, tp3: verdict === "none" ? null : j.tp3 ?? null,
    planned_rr: rr, summary: String(j.summary || "").slice(0, 800), analysis: { ...j, atr: r5(ctx.A), lastClose: r5(ctx.price), engine: ctx.engine.skipped ? { skipped: true, reason: ctx.engine.reason } : { direction: ctx.engine.direction, grade: ctx.engine.grade, entry: ctx.engine.entry, stopLoss: ctx.engine.stopLoss, takeProfit: ctx.engine.takeProfit } },
    reject_reason: bad, input_tokens: usage.input_tokens ?? null, output_tokens: usage.output_tokens ?? null,
  };
  const { data: saved, error } = await supabaseAdmin.from("ai_analyses").insert(rec).select().maybeSingle();
  if (error) throw new Error(error.message);

  if (status === "valid" && config?.telegram_enabled && config.telegram_chat_id && saved.confidence >= (Number(process.env.AI_MIN_CONFIDENCE) || 60)) {
    await sendTelegramMessage(config.telegram_chat_id, formatAiMessage(saved));
    await supabaseAdmin.from("ai_analyses").update({ notified: true }).eq("id", saved.id);
  }
  return { skipped: false, analysis: saved };
}

const esc = (t) => String(t ?? "").replace(/[_*`\[]/g, " ");
function formatAiMessage(a) {
  const j = a.analysis || {};
  return [`*AI ANALYST · ${a.pair} · ${a.verdict === "long" ? "BUY" : "SELL"}* (confidence ${a.confidence}%)`, esc(a.summary), "",
    `Entry (${j.entry_type || "limit"}): *${a.entry}*`, `Stop loss: *${a.stop_loss}*`, `TP1 ${a.tp1} · TP2 ${a.tp2}${a.tp3 ? ` · TP3 ${a.tp3}` : ""}  (${a.planned_rr}R to TP2)`, "",
    `Invalidation: ${esc(j.invalidation)}`, "_AI opinion checked against hard risk rules. It is advice, not a guarantee — run your checklist._"].join("\n");
}

module.exports = { analyzeWithClaude, enabled, MODEL: null, validate, buildContext, parseJson, formatAiMessage };
