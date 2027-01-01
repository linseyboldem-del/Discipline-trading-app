// Signal detection entry point. The old heuristic scanner is kept in legacy.js for reference only.
// Two engines share one output shape:
//   "primary" (engine.js, default): sweep -> structure shift -> best zone, where the top-tier zone is a TRUE ICT unicorn (breaker block + FVG),
//                                  with honest limit / market entry handling.
//   "classic": the previous primary logic frozen as a yardstick (FVG+OB "unicorn", limit-only entries). Its signals are stored with model "classic_*".
//   "silverbullet": ICT Silver Bullet: displacement + FVG inside the 03-04, 10-11 and 14-15 New York windows.
const { analyze } = require("./engine");
//   "asian": Asian-range sweep at the London open (model "asian_sweep"). "trendob": trend order block retest (model "trend_ob").
function analyzePair(pair, candlesByTimeframe, opts = {}) { return analyze(pair, candlesByTimeframe, opts); }
// single-model engines: the analyze() switch they turn on, and the signal model they are stored under
const SINGLE = { silverbullet: "sb", asian: "asian", trendob: "trendob" };
const ENGINE_MODEL = { silverbullet: "silver_bullet", asian: "asian_sweep", trendob: "trend_ob" };
function analyzeWith(engine, pair, candlesByTimeframe, opts = {}) {
  if (SINGLE[engine]) { // stored with their own model name, so each engine keeps its own signals
    const r = analyze(pair, candlesByTimeframe, { ...opts, [SINGLE[engine]]: true });
    if (r && !r.skipped) { r.engine = engine; if (r.reasoning) r.reasoning.engine = engine; }
    return r;
  }
  if (engine !== "classic") return analyze(pair, candlesByTimeframe, opts);
  const r = analyze(pair, candlesByTimeframe, { ...opts, classic: true });
  if (!r || r.skipped) return r;
  r.model = `classic_${r.model}`; r.engine = "classic"; if (r.reasoning) r.reasoning.engine = "classic";
  return r;
}
const MODEL_ENGINE = Object.fromEntries(Object.entries(ENGINE_MODEL).map(([e, m]) => [m, e]));
const engineOfModel = (m) => (typeof m === "string" && m.startsWith("classic_") ? "classic" : MODEL_ENGINE[m] || "primary");
const isClassicModel = (m) => typeof m === "string" && m.startsWith("classic_");
const ENGINES = ["primary", "silverbullet", "asian", "trendob", "classic"];
module.exports = { analyzePair, analyzeWith, isClassicModel, engineOfModel, ENGINES, ENGINE_MODEL, ...require("./profiles") };
