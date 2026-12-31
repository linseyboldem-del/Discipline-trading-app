require("dotenv").config();
require("./middleware/asyncErrors");
const express = require("express");
const cors = require("cors");

const { requireAuth } = require("./middleware/requireAuth");
const { requireScannerKey } = require("./middleware/requireScannerKey");
const checklistRoute = require("./routes/checklist");
const coachRoute = require("./routes/coach");
const analyticsRoute = require("./routes/analytics");
const ingestRoute = require("./routes/ingest");
const scannerRoute = require("./routes/scanner");
const aiRoute = require("./routes/ai");
const systemRoute = require("./routes/system");
const { startScheduler } = require("./lib/scheduler");
const { mountTerminal } = require("./routes/terminal");

const { securityHeaders, rateLimit, corsOrigins } = require("./middleware/security");

const app = express();
app.set("trust proxy", 1);              // Render puts one proxy in front: needed so rate limits see the real caller address
app.disable("x-powered-by");
app.use(securityHeaders);
const origins = corsOrigins();
app.use(cors({
  origin: (origin, cb) => cb(null, !origin || origins.includes(origin)),   // no Origin header = the bridge or curl, which are not browsers
  methods: ["GET", "POST", "PATCH", "PUT", "DELETE"], allowedHeaders: ["Authorization", "Content-Type", "X-Scanner-Key"], maxAge: 600,
}));

// Machine-to-machine ingest (the bridge): the key is checked BEFORE the large body is read
app.use(["/api/terminal/ingest", "/api/scanner/ingest"], requireScannerKey, express.json({ limit: "8mb" }));
app.use(express.json({ limit: "1mb" }));

// per-address ceiling for everything that is not the bridge
const ipLimit = rateLimit({ windowMs: 60000, max: 1500, name: "requests" });
app.use("/api", (req, res, next) => (req.path.startsWith("/terminal/ingest") || req.path.startsWith("/scanner/ingest") ? next() : ipLimit(req, res, next)));

app.get("/health", (req, res) => res.json({ ok: true }));

// Machine-to-machine: authenticated via shared secret, not user session
app.use("/api/scanner/ingest", requireScannerKey, ingestRoute);

// Everything below requires a valid Supabase session token
app.use("/api/checklist", requireAuth, checklistRoute);
app.use("/api/coach", requireAuth, coachRoute);
app.use("/api/analytics", requireAuth, analyticsRoute);
app.use("/api/scanner", requireAuth, scannerRoute);
app.use("/api/ai", requireAuth, rateLimit({ windowMs: 60000, max: 40, key: (r) => r.user?.id, name: "AI requests" }), aiRoute);
app.use("/api/system", requireAuth, systemRoute);

// Terminal: live charts + paper trading
mountTerminal(app, { requireAuth, requireScannerKey });

// last line of defence: never send stack traces or internals to a caller
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err?.type === "entity.too.large") return res.status(413).json({ error: "Request too large" });
  if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON" });
  console.error("[server]", err?.message || err);
  res.status(500).json({ error: "Server error" });
});

const PORT = process.env.PORT || 8787;
app.listen(PORT, () => {
  console.log(`EdgeFlo backend listening on :${PORT}`);
  if (process.env.ENABLE_SCANNER_SCHEDULER !== "false") {
    startScheduler(Number(process.env.SCAN_INTERVAL_MINUTES) || 15);
  }
});
