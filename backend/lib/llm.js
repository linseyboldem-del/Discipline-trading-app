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
function info() { const p = pick(); return p ? { provider: p, label: PROVIDERS[p].label, model: process.env.AI_ANALYST_MODEL || PROVIDERS[p].model } : { provider: null, label: "none", model: null }; }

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

async function complete({ system, user, maxTokens = 1200 }) {
  const provider = pick(); if (!provider) throw new Error("No AI key set. Add GEMINI_API_KEY (free) or GROQ_API_KEY (free) on Render.");
  const { model } = info(), key = process.env[PROVIDERS[provider].key];
  if (provider === "gemini") {
    const j = await post(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { "x-goog-api-key": key }, {
      systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: maxTokens + 2000, responseMimeType: "application/json" },
    });
    const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
    if (!text) throw new Error(`Gemini returned no text (${j.candidates?.[0]?.finishReason || j.promptFeedback?.blockReason || "unknown reason"})`);
    return { text, model, provider, usage: { input: j.usageMetadata?.promptTokenCount, output: j.usageMetadata?.candidatesTokenCount } };
  }
  if (provider === "groq" || provider === "openrouter") {
    const url = provider === "groq" ? "https://api.groq.com/openai/v1/chat/completions" : "https://openrouter.ai/api/v1/chat/completions";
    const body = { model, temperature: 0.2, max_tokens: maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: user }] };
    if (provider === "groq") body.response_format = { type: "json_object" };
    const j = await post(url, { authorization: `Bearer ${key}` }, body);
    const text = j.choices?.[0]?.message?.content; if (!text) throw new Error("The AI provider returned no text");
    return { text, model, provider, usage: { input: j.usage?.prompt_tokens, output: j.usage?.completion_tokens } };
  }
  const Anthropic = require("@anthropic-ai/sdk");
  const msg = await new Anthropic({ apiKey: key }).messages.create({ model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] });
  return { text: msg.content.filter((b) => b.type === "text").map((b) => b.text).join(""), model, provider, usage: { input: msg.usage?.input_tokens, output: msg.usage?.output_tokens } };
}
module.exports = { complete, available, info, PROVIDERS };
