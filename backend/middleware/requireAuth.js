const crypto = require("crypto");
const { supabaseAdmin } = require("../db/supabaseAdmin");
const { failureGate, list } = require("./security");

// Verifies the Supabase access token the frontend sends and attaches { id, email } to req.user.
// ALLOWED_EMAILS / ALLOWED_USER_IDS (Render env, comma separated) restrict the backend to your own account(s):
// without it, anyone who can sign up to the Supabase project would get a valid login here.
const gate = failureGate({ windowMs: 10 * 60 * 1000, max: 40 });
const cache = new Map();                       // sha256(token) -> { user, exp }; 60 s, so a revoked session stops working within a minute
setInterval(() => { const n = Date.now(); for (const [k, v] of cache) if (v.exp <= n) cache.delete(k); }, 60000).unref?.();

async function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!token || token.length > 4096) { return res.status(401).json({ error: "Missing bearer token" }); }
  if (gate.blocked(req.ip)) return res.status(429).json({ error: "Too many failed sign-ins from this address. Try again later." });

  const k = crypto.createHash("sha256").update(token).digest("hex");
  let user = cache.get(k)?.exp > Date.now() ? cache.get(k).user : null;
  if (!user) {
    const { data, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !data?.user) { gate.fail(req.ip); return res.status(401).json({ error: "Invalid or expired session" }); }
    user = { id: data.user.id, email: data.user.email };
    const emails = list(process.env.ALLOWED_EMAILS), ids = list(process.env.ALLOWED_USER_IDS);
    if ((emails.length || ids.length) && !emails.includes(String(user.email || "").toLowerCase()) && !ids.includes(String(user.id).toLowerCase())) {
      gate.fail(req.ip); console.warn(`[security] blocked account ${user.email} (not on the allowlist) from ${req.ip}`);
      return res.status(403).json({ error: "This account is not allowed to use this system." });
    }
    cache.set(k, { user, exp: Date.now() + 60000 });
  }
  req.user = user;
  next();
}

module.exports = { requireAuth };
