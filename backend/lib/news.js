// Economic calendar (Forex Factory weekly JSON feed) with a 30 minute cache.
// If the feed cannot be reached the app keeps working; news blocking is simply skipped
// and the News page shows the error.
// The free feed rate-limits shared hosting IPs (HTTP 429), so: several mirrors, a long cache, a back-off
// after a refusal, and a copy saved in Supabase so a Render restart never needs to hit the feed again.
const FEEDS = [process.env.NEWS_FEED_URL, "https://nfs.faireconomy.media/ff_calendar_thisweek.json", "https://cdn-nfs.faireconomy.media/ff_calendar_thisweek.json"].filter(Boolean);
const TTL_MS = 60 * 60 * 1000;          // refresh hourly when healthy
const RETRY_MS = 15 * 60 * 1000;        // wait 15 min after a failure (30 after a 429)
let cache = { at: 0, events: [], error: null };
let inflight = null, loadedDb = false, lastTry = 0;
const db = () => { try { return require("../db/supabaseAdmin").supabaseAdmin; } catch { return null; } };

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

async function loadSaved() {
  loadedDb = true;
  try {
    const { data } = await db().from("news_cache").select("events, fetched_at").eq("id", 1).maybeSingle();
    if (data?.events?.length && !cache.events.length) cache = { at: new Date(data.fetched_at).getTime(), events: data.events, error: null };
  } catch { /* table not created yet - fine */ }
}
async function save(events) { try { await db().from("news_cache").upsert({ id: 1, events, fetched_at: new Date().toISOString() }); } catch { /* optional */ } }

async function fetchOne(url) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { "user-agent": "Mozilla/5.0 (compatible; discipline-app)", accept: "application/json" } });
    if (!r.ok) { const e = new Error(`Calendar feed answered ${r.status}`); e.status = r.status; throw e; }
    return normalize(await r.json());
  } finally { clearTimeout(t); }
}

async function ensure(force = false) {
  if (!loadedDb) await loadSaved();
  if (!force && Date.now() - cache.at < TTL_MS) return cache;
  if (force && Date.now() - lastTry < 60000) return cache; // Refresh button spam protection
  if (inflight) return inflight;
  inflight = (async () => {
    lastTry = Date.now();
    let lastErr = null, limited = false;
    for (const url of FEEDS) {
      try {
        const events = await fetchOne(url);
        if (events.length) { cache = { at: Date.now(), events, error: null }; save(events); return cache; }
        lastErr = new Error("Calendar feed returned no events");
      } catch (e) { lastErr = e; if (e.status === 429) limited = true; }
    }
    // keep the old events (still useful), and back off before trying again
    const wait = limited ? RETRY_MS * 2 : RETRY_MS;
    cache = { at: Date.now() - TTL_MS + wait, events: cache.events, error: (lastErr?.message || "Calendar feed unreachable") + (cache.events.length ? " — showing the last saved calendar." : "") };
    return cache;
  })().finally(() => { inflight = null; });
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

module.exports = { retryInSec: () => Math.max(0, Math.ceil((60000 - (Date.now() - lastTry)) / 1000)), ensure, blocking, nextHigh, currenciesFor, state: () => cache, _setForTest: (events) => { cache = { at: Date.now(), events, error: null }; } };
