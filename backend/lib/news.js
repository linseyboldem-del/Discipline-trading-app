// Economic calendar (Forex Factory weekly JSON feed) with a 30 minute cache.
// If the feed cannot be reached the app keeps working; news blocking is simply skipped
// and the News page shows the error.
const FEED = process.env.NEWS_FEED_URL || "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
const TTL_MS = 30 * 60 * 1000;
let cache = { at: 0, events: [], error: null };
let inflight = null;

function normalize(raw) {
  const out = [];
  for (const e of Array.isArray(raw) ? raw : []) {
    const time = new Date(e.date).getTime();
    if (!isFinite(time)) continue;
    out.push({
      title: String(e.title || ""), currency: String(e.country || "").toUpperCase(),
      impact: String(e.impact || "").toLowerCase(), time,
      forecast: e.forecast || null, previous: e.previous || null, actual: e.actual || null,
    });
  }
  return out.sort((a, b) => a.time - b.time);
}

async function ensure(force = false) {
  if (!force && Date.now() - cache.at < TTL_MS) return cache;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 8000);
      const r = await fetch(FEED, { signal: ctl.signal, headers: { "user-agent": "discipline-app" } });
      clearTimeout(t);
      if (!r.ok) throw new Error(`Calendar feed answered ${r.status}`);
      cache = { at: Date.now(), events: normalize(await r.json()), error: null };
    } catch (e) {
      // keep old events, retry in 2 minutes
      cache = { at: Date.now() - TTL_MS + 2 * 60 * 1000, events: cache.events, error: e.message || String(e) };
    } finally { inflight = null; }
    return cache;
  })();
  return inflight;
}

function currenciesFor(symbol) {
  const s = String(symbol || "").toUpperCase();
  const fx = s.match(/^([A-Z]{3})([A-Z]{3})/);
  const known = ["USD", "EUR", "GBP", "JPY", "AUD", "NZD", "CAD", "CHF", "CNY"];
  if (fx && known.includes(fx[1]) && known.includes(fx[2])) return [fx[1], fx[2]];
  if (/^(XAU|XAG|GOLD|SILVER|XPT|XPD)/.test(s)) return ["USD"];
  if (/(US30|US500|US100|USTEC|NAS|NDX|SPX|WS30|DJ|DOW|SP500)/.test(s)) return ["USD"];
  if (/(GER|DE40|DE30|DAX|EU50|STOXX|FRA40)/.test(s)) return ["EUR"];
  if (/(UK100|FTSE)/.test(s)) return ["GBP"];
  if (/(JP225|NIKKEI|JPN)/.test(s)) return ["JPY"];
  if (/(AUS200)/.test(s)) return ["AUD"];
  if (/(BTC|ETH|LTC|XRP|SOL|CRYPTO)/.test(s)) return ["USD"];
  if (/(OIL|BRENT|WTI|NGAS|CL-)/.test(s)) return ["USD"];
  return [];
}

// Events that should block a trade in `symbol` right now.
function blocking(symbol, nowMs, minutes, impacts = ["high"]) {
  const cur = currenciesFor(symbol);
  if (!cur.length || !(minutes > 0)) return [];
  return cache.events.filter((e) => cur.includes(e.currency) && impacts.includes(e.impact) && Math.abs(e.time - nowMs) <= minutes * 60000);
}

function nextHigh(nowMs, impacts = ["high"]) {
  return cache.events.find((e) => impacts.includes(e.impact) && e.time >= nowMs - 5 * 60000) || null;
}

module.exports = { ensure, blocking, nextHigh, currenciesFor, state: () => cache, _setForTest: (events) => { cache = { at: Date.now(), events, error: null }; } };
