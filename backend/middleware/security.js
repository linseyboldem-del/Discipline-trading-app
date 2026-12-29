// Security helpers with no extra dependencies (so package-lock.json stays as it is).
const crypto = require("crypto");

// sha256 of an ingest key that was committed to a PUBLIC repo in August 2026. If it is ever in use again the System Health page turns red.
const LEAKED_KEY_SHA256 = ["89323c02bd6e269bdb959ca7e297763374110cfe6e332312bdc32a19d07d2072"];
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

function securityHeaders(req, res, next) {
  res.removeHeader("X-Powered-By");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");   // this is a JSON API: nothing in it should ever run in a browser
  res.setHeader("Cache-Control", "no-store");
  next();
}

// Fixed-window limiter kept in memory (one Render instance). key(req) picks who is being counted.
function rateLimit({ windowMs, max, key = (req) => req.ip, name = "requests" }) {
  const hits = new Map();
  const t = setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset <= now) hits.delete(k); }, Math.min(windowMs, 60000)); t.unref?.();
  return (req, res, next) => {
    const k = String(key(req) || "anon"), now = Date.now();
    let h = hits.get(k); if (!h || h.reset <= now) { h = { n: 0, reset: now + windowMs }; hits.set(k, h); }
    if (++h.n > max) { res.setHeader("Retry-After", Math.ceil((h.reset - now) / 1000)); return res.status(429).json({ error: `Too many ${name}. Try again in a moment.` }); }
    next();
  };
}

// counts only failures (wrong key / bad token) so a guessing attack is slowed without hurting normal use
function failureGate({ windowMs, max }) {
  const fails = new Map();
  return {
    blocked(ip) { const f = fails.get(ip); return !!f && f.reset > Date.now() && f.n >= max; },
    fail(ip) { const now = Date.now(); let f = fails.get(ip); if (!f || f.reset <= now) { f = { n: 0, reset: now + windowMs }; fails.set(ip, f); } f.n++; },
  };
}

const list = (v) => String(v || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
function corsOrigins() {
  const given = list(process.env.FRONTEND_ORIGIN).filter((o) => o !== "*");
  return given.length ? given : ["https://discipline-trading-app.vercel.app", "http://localhost:5173"];
}

function securityStatus() {
  const key = process.env.SCANNER_INGEST_KEY || "", out = [];
  const add = (id, ok, text, level = ok ? "ok" : "bad") => out.push({ id, ok, level, text });
  const allow = list(process.env.ALLOWED_EMAILS).length + list(process.env.ALLOWED_USER_IDS).length;
  add("allowlist", allow > 0, allow ? `Only ${allow} approved account(s) can use the backend.` : "ALLOWED_EMAILS is not set on Render: anyone who can sign up to your Supabase project can use your backend. Set it to your email.");
  const fo = list(process.env.FRONTEND_ORIGIN);
  add("cors", fo.length > 0 && !fo.includes("*"), fo.length && !fo.includes("*") ? "Browser access is limited to your own site." : "FRONTEND_ORIGIN is not set (or is *). Set it on Render to your Vercel address.", fo.length && !fo.includes("*") ? "ok" : "warn");
  add("key", key.length >= 32 && !LEAKED_KEY_SHA256.includes(sha(key)), !key ? "SCANNER_INGEST_KEY is missing." : LEAKED_KEY_SHA256.includes(sha(key)) ? "SCANNER_INGEST_KEY is the one that leaked on GitHub. Replace it now (Render and the bridge .env)." : key.length < 32 ? "SCANNER_INGEST_KEY is short. Use 40+ random characters." : "Bridge key is long and not a known leaked key.");
  add("exec", true, process.env.DISABLE_EXECUTION === "1" ? "Trade execution is switched OFF on the server (DISABLE_EXECUTION=1)." : "Execution kill switch: set DISABLE_EXECUTION=1 on Render to stop every order instantly.", process.env.DISABLE_EXECUTION === "1" ? "warn" : "info");
  return out;
}

module.exports = { securityHeaders, rateLimit, failureGate, corsOrigins, securityStatus, sha, LEAKED_KEY_SHA256, list };
