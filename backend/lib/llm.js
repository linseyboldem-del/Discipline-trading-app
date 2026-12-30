// One small adapter so the AI analyst works with a FREE model provider as well as Anthropic.
// Pick with AI_PROVIDER (gemini | groq | openrouter | anthropic). If unset, the first API key found is used, free ones first.
const PROVIDERS = {
  gemini: { key: "GEMINI_API_KEY", model: "gemini-flash-latest", label: "Google Gemini (free tier)" },
  groq: { key: "GROQ_API_KEY", model: "llama-3.3-70b-versatile", label: "Groq Llama (free tier)" },
  openrouter: { key: "OPENROUTER_API_KEY", model: "meta-llama/llama-3.3-70b-instruct:free", label: "OpenRouter (free models)" },
  anthropic: { key: "ANTHROPIC_API_KEY", model: "claude-sonnet-4-6", label: "Anthropic Claude (paid)" },
};
function pick() {
  const want = (process.env.AI_PROVIDER || "").toLowerCase();
  if (want && PROVIDERS[want] && process.env[PROVIDERS[want].key]) return want;
  return ["gemini", "groq", "openrouter", "anthropic"].find((p) => process.env[PROVIDERS[p].key]) || null;
}
const available = () => !!pick();
// Free providers retire/rename models often, so (unless AI_ANALYST_MODEL pins one) ask the provider which models THIS key can use.
const PREFER = {
  groq: ["llama-3.3-70b-versatile", "openai/gpt-oss-120b", "openai/gpt-oss-20b", "meta-llama/llama-4-scout-17b-16e-instruct", "qwen/qwen3-32b", "llama-3.1-8b-instant"],
  openrouter: ["meta-llama/llama-3.3-70b-instruct:free", "openai/gpt-oss-120b:free", "deepseek/deepseek-chat-v3.1:free", "google/gemini-2.0-flash-exp:free"],
  gemini: ["gemini-flash-latest", "gemini-2.5-flash", "gemini-2.0-flash", "gemini-flash-lite-latest"],
};
const NOT_CHAT = /whisper|tts|speech|guard|embed|image|audio|orpheus|playai|prompt-guard|safeguard|imagen|veo|aqa/i;
const found = {};
async function discover(provider, key) {
  if (found[provider]?.length) return found[provider];
  let ids = [];
  try {
    if (provider === "gemini") {
      const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { headers: { "x-goog-api-key": key } }); const j = await r.json();
      ids = (j.models || []).filter((m) => (m.supportedGenerationMethods || []).includes("generateContent")).map((m) => String(m.name).replace(/^models\//, ""));
    } else {
      const r = await fetch(provider === "groq" ? "https://api.groq.com/openai/v1/models" : "https://openrouter.ai/api/v1/models", { headers: { authorization: `Bearer ${key}` } }); const j = await r.json();
      ids = (j.data || []).map((m) => m.id);
      if (provider === "openrouter") ids = ids.filter((i) => i.endsWith(":free"));
    }
  } catch { ids = []; }
  ids = ids.filter((i) => !NOT_CHAT.test(i));
  const ordered = [...PREFER[provider].filter((m) => ids.includes(m)), ...ids.filter((i) => !PREFER[provider].includes(i))];
  found[provider] = ordered; return ordered;
}
function info() { const p = pick(); return p ? { provider: p, label: PROVIDERS[p].label, model: process.env.AI_ANALYST_MODEL || found[p]?.[0] || "auto" } : { provider: null, label: "none", model: null }; }

async function post(url, headers, body) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 60000);
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: ctl.signal });
    const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = null; }
    if (!r.ok) {
      const msg = j?.error?.message || j?.error || text.slice(0, 200);
      throw new Error(r.status === 429 ? `The free AI quota is used up for now (${String(msg).slice(0, 120)}). Try again later.` : `AI provider answered ${r.status}: ${String(msg).slice(0, 200)}`);
    }
    return j;
  } finally { clearTimeout(t); }
}

// When one free provider's quota is used up, try the next provider that has a key (add GEMINI_API_KEY as a second free pool).
async function complete(args) {
  const first = pick(); if (!first) throw new Error("No AI key set. Add GEMINI_API_KEY (free) or GROQ_API_KEY (free) on Render.");
  const order = [first, ...["gemini", "groq", "openrouter"].filter((p) => p !== first && process.env[PROVIDERS[p].key])];
  let lastErr;
  for (const p of order) {
    try { return await completeWith(p, args); }
    catch (e) { lastErr = e; if (!/quota|rate limit|429|overloaded|503/i.test(e.message)) throw e; }
  }
  throw lastErr;
}
async function completeWith(provider, { system, user, maxTokens = 1200, json = true }) {
  const key = process.env[PROVIDERS[provider].key];
  if (provider !== "anthropic" && !process.env.AI_ANALYST_MODEL) {
    const models = [...(await discover(provider, key))];
    if (!models.length) models.push(PROVIDERS[provider].model); // listing failed: try the default name
    let lastErr;
    for (const m of models.slice(0, 5)) {
      try { return await run(provider, key, m, { system, user, maxTokens, json }); }
      catch (e) { lastErr = e; if (!/404|does not exist|not found|no access|decommission|deprecat|400|quota|rate limit|429|overloaded|503/i.test(e.message)) throw e; found[provider] = models.filter((x) => x !== m); }
    }
    throw lastErr;
  }
  return run(provider, key, process.env.AI_ANALYST_MODEL || PROVIDERS[provider].model, { system, user, maxTokens, json });
}

async function run(provider, key, model, { system, user, maxTokens, json }) {
  if (provider === "gemini") {
    const j = await post(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { "x-goog-api-key": key }, {
      systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: maxTokens + 2000, ...(json ? { responseMimeType: "application/json" } : {}) },
    });
    const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
    if (!text) throw new Error(`Gemini returned no text (${j.candidates?.[0]?.finishReason || j.promptFeedback?.blockReason || "unknown reason"})`);
    return { text, model, provider, usage: { input: j.usageMetadata?.promptTokenCount, output: j.usageMetadata?.candidatesTokenCount } };
  }
  if (provider === "groq" || provider === "openrouter") {
    const url = provider === "groq" ? "https://api.groq.com/openai/v1/chat/completions" : "https://openrouter.ai/api/v1/chat/completions";
    const body = { model, temperature: 0.2, max_tokens: /gpt-oss|qwen3|deepseek|r1/i.test(model) ? maxTokens + 3000 : maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: user }] };
    if (/gpt-oss/i.test(model)) body.reasoning_effort = "low"; // reasoning models burn tokens thinking; keep it short on a free quota
    if (provider === "groq" && json) body.response_format = { type: "json_object" };
    let j;
    try { j = await post(url, { authorization: `Bearer ${key}` }, body); }
    catch (e) { if (body.response_format && /response_format|json/i.test(e.message)) { delete body.response_format; j = await post(url, { authorization: `Bearer ${key}` }, body); } else throw e; }
    const text = j.choices?.[0]?.message?.content; if (!text) throw new Error("The AI provider returned no text");
    return { text, model, provider, usage: { input: j.usage?.prompt_tokens, output: j.usage?.completion_tokens } };
  }
  const Anthropic = require("@anthropic-ai/sdk");
  const msg = await new Anthropic({ apiKey: key }).messages.create({ model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] });
  return { text: msg.content.filter((b) => b.type === "text").map((b) => b.text).join(""), model, provider, usage: { input: msg.usage?.input_tokens, output: msg.usage?.output_tokens } };
}
module.exports = { complete, available, info, PROVIDERS };
