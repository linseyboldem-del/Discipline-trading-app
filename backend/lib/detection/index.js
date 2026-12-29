// Signal detection entry point. The old heuristic scanner is kept in legacy.js for reference only.
const { analyze } = require("./engine");
function analyzePair(pair, candlesByTimeframe, opts = {}) { return analyze(pair, candlesByTimeframe, opts); }
module.exports = { analyzePair, ...require("./profiles") };
