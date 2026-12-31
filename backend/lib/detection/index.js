// Signal detection entry point. The old heuristic scanner is kept in legacy.js for reference only.
// Two engines share one output shape:
//   "primary" (engine.js, default): sweep -> structure shift -> best zone, where the top-tier zone is a TRUE ICT unicorn (breaker block + FVG),
//                                  with honest limit / market entry handling.
//   "classic": the previous primary logic frozen as a yardstick (FVG+OB "unicorn", limit-only entries). Its signals are stored with model "classic_*".
// Slot two is meant to host a different model once designed.
const { analyze } = require("./engine");
function analyzePair(pair, candlesByTimeframe, opts = {}) { return analyze(pair, candlesByTimeframe, opts); }
function analyzeWith(engine, pair, candlesByTimeframe, opts = {}) {
  if (engine !== "classic") return analyze(pair, candlesByTimeframe, opts);
  const r = analyze(pair, candlesByTimeframe, { ...opts, classic: true });
  if (!r || r.skipped) return r;
  r.model = `classic_${r.model}`; r.engine = "classic"; if (r.reasoning) r.reasoning.engine = "classic";
  return r;
}
const isClassicModel = (m) => typeof m === "string" && m.startsWith("classic_");
module.exports = { analyzePair, analyzeWith, isClassicModel, ...require("./profiles") };
