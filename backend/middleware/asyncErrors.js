// Express 4 does not catch errors thrown inside async route handlers: they become unhandled promise rejections, which crash
// the process on current Node versions (on Render that means 30-60 s of downtime and lost in-memory prices). This makes every
// rejected handler go to the normal error middleware instead (a clean 500), and logs anything else that slips through.
const Layer = require("express/lib/router/layer");

const original = Layer.prototype.handle_request;
Layer.prototype.handle_request = function handle(req, res, next) {
  const fn = this.handle;
  if (typeof fn !== "function" || fn.length > 3) return original.call(this, req, res, next); // error middleware: leave alone
  try {
    const out = fn(req, res, next);
    if (out && typeof out.catch === "function") out.catch(next);
  } catch (err) { next(err); }
};

process.on("unhandledRejection", (reason) => { console.error("[unhandledRejection]", reason?.stack || reason?.message || reason); });
process.on("uncaughtException", (err) => { console.error("[uncaughtException]", err?.stack || err?.message || err); });
