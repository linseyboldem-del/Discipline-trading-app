// The Python MT5 bridge is a trusted machine-to-machine caller, not a browser session, so it authenticates with a
// shared secret. The comparison is constant-time, the server refuses to run with a weak or missing key, and repeated
// wrong guesses from one address are blocked.
const crypto = require("crypto");
const { failureGate, sha, LEAKED_KEY_SHA256 } = require("./security");
const gate = failureGate({ windowMs: 10 * 60 * 1000, max: 15 });

function requireScannerKey(req, res, next) {
  const expected = process.env.SCANNER_INGEST_KEY || "";
  if (expected.length < 24) return res.status(503).json({ error: "Server has no strong SCANNER_INGEST_KEY configured." });
  if (LEAKED_KEY_SHA256.includes(sha(expected))) return res.status(503).json({ error: "SCANNER_INGEST_KEY is a leaked key. Replace it on Render and in the bridge .env." });
  if (gate.blocked(req.ip)) return res.status(429).json({ error: "Too many wrong keys. Try again later." });
  const given = String(req.headers["x-scanner-key"] || "");
  const a = crypto.createHash("sha256").update(given).digest(), b = crypto.createHash("sha256").update(expected).digest();
  if (!given || !crypto.timingSafeEqual(a, b)) { gate.fail(req.ip); console.warn(`[security] bad scanner key from ${req.ip}`); return res.status(401).json({ error: "Invalid or missing scanner key" }); }
  next();
}

module.exports = { requireScannerKey };
