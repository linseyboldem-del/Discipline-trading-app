// Live market state held in memory: quotes, contract specs, the MT5 instrument
// catalog, and what the browser is currently looking at (so the bridge only
// streams what is needed).
const M = require("./paperMath");

const quotes = new Map(); // pair -> { bid, ask, time, receivedAt }
const specRows = new Map(); // pair -> spec row sent by the bridge
let catalog = []; // [{ symbol, description, category, subcategory, digits }]
let catalogAt = 0;
const symbolInterest = new Map(); // pair -> last time the browser asked for it
const candleInterest = new Map(); // "pair|tf" -> last time the browser asked

const FRESH_MS = 30_000;
const INTEREST_MS = 90_000;
const MAX_STREAM = 40;

function setQuotes(list) {
  const now = Date.now();
  let n = 0;
  for (const q of list || []) {
    const bid = Number(q.bid), ask = Number(q.ask);
    if (!q.pair || !(bid > 0) || !(ask > 0)) continue;
    quotes.set(q.pair, { bid, ask, time: Number(q.time) || null, receivedAt: now });
    n++;
  }
  return n;
}

function setSpecs(list) {
  for (const s of list || []) if (s && s.pair && Number(s.tick_size) > 0 && Number(s.tick_value) > 0) specRows.set(s.pair, s);
}
const hasSpec = (pair) => specRows.has(pair);
const getSpec = (pair) => M.getSpec(pair, specRows.get(pair));
const getQuote = (pair) => quotes.get(pair) || null;

// live | closed | offline | none
function quoteState(pair, nowMs = Date.now()) {
  const q = quotes.get(pair);
  if (!q) return "none";
  if (nowMs - q.receivedAt > FRESH_MS) return "offline";
  if (q.time) {
    let maxTick = 0;
    for (const o of quotes.values()) if (nowMs - o.receivedAt <= FRESH_MS && o.time && o.time > maxTick) maxTick = o.time;
    const relativelyOld = maxTick - q.time > 180; // others are ticking, this one is not
    const absolutelyOld = nowMs / 1000 + 7200 - q.time > 3 * 3600; // whole market asleep (weekend)
    if (relativelyOld || absolutelyOld) return "closed";
  }
  return "live";
}
const isLive = (pair) => quoteState(pair) === "live";

function quotesFor(symbols) {
  const out = {}, specs = {};
  const now = Date.now();
  for (const p of symbols) {
    const q = quotes.get(p);
    if (q) out[p] = { bid: q.bid, ask: q.ask, time: q.time, ageSec: (now - q.receivedAt) / 1000, state: quoteState(p, now) };
    if (specRows.has(p)) specs[p] = getSpec(p);
  }
  return { quotes: out, specs };
}

// ---- catalog -------------------------------------------------------------
const CATS = [
  [/forex|fx|currenc/i, "Forex"], [/crypto|bitcoin/i, "Crypto"], [/metal|gold|silver/i, "Metals"],
  [/energ|oil|gas|commod/i, "Energies"], [/ind(ex|ices)|cash/i, "Indices"], [/stock|share|equit/i, "Stocks"],
];
function categorize(path = "", symbol = "") {
  const first = String(path).split(/[\\/]/)[0];
  for (const [re, name] of CATS) if (re.test(first)) return name;
  for (const [re, name] of CATS) if (re.test(path)) return name;
  if (/^(XAU|XAG|XPT|XPD)/i.test(symbol)) return "Metals";
  if (/^[A-Z]{6}$/.test(symbol)) return "Forex";
  return "Other";
}
function setCatalog(list, reset) {
  if (reset) catalog = [];
  const seen = new Set(catalog.map((c) => c.symbol));
  for (const s of list || []) {
    if (!s || !s.symbol || seen.has(s.symbol)) continue;
    const parts = String(s.path || "").split(/[\\/]/);
    catalog.push({
      symbol: s.symbol, description: s.description || "", digits: Number(s.digits) || 2,
      category: categorize(s.path, s.symbol), subcategory: parts.length > 2 ? parts[1] : "",
    });
    seen.add(s.symbol);
  }
  catalogAt = Date.now();
}
const getCatalog = () => catalog;
const catalogAge = () => (catalogAt ? (Date.now() - catalogAt) / 1000 : Infinity);

// ---- what to stream ----------------------------------------------------------
function touchSymbols(symbols) { const t = Date.now(); for (const s of symbols) symbolInterest.set(s, t); }
function touchCandles(pair, tf) { candleInterest.set(`${pair}|${tf}`, Date.now()); }

function getWants(extraSymbols = []) {
  const now = Date.now();
  const symbols = new Set(extraSymbols);
  for (const [s, t] of symbolInterest) if (now - t <= INTEREST_MS) symbols.add(s);
  const candles = [];
  for (const [k, t] of candleInterest) {
    if (now - t > INTEREST_MS) continue;
    const [pair, timeframe] = k.split("|");
    candles.push({ pair, timeframe });
    symbols.add(pair);
  }
  const list = [...symbols].slice(0, MAX_STREAM);
  return {
    symbols: list, candles,
    needSpecs: list.filter((s) => !specRows.has(s)),
    needCatalog: catalog.length === 0,
  };
}

let bridgeVer = null, bridgeAt = 0;
const noteBridge = (v) => { bridgeVer = v || "old"; bridgeAt = Date.now(); };
const bridgeInfo = () => ({ version: bridgeVer, seenSecAgo: bridgeAt ? Math.round((Date.now() - bridgeAt) / 1000) : null });

module.exports = {
  noteBridge, bridgeInfo,
  setQuotes, setSpecs, hasSpec, getSpec, getQuote, quoteState, isLive, quotesFor,
  setCatalog, getCatalog, catalogAge, touchSymbols, touchCandles, getWants,
};
