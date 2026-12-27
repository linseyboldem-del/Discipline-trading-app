// Server-side price alerts. The bridge already posts ticks every ~2s, so each tick checks the active alerts and sends
// a Telegram message the moment price crosses, even when the Terminal is closed. Stored in price_alerts.
const Mk = require("./market");
const { sendTelegramMessage } = require("./telegram");

const PAIR_RE = /^[A-Za-z0-9._#&-]{2,24}$/;
let cache = { at: 0, rows: [] };
const bust = () => { cache.at = 0; };

async function list(db, userId) {
  const { data, error } = await db.from("price_alerts").select("*").eq("user_id", userId).order("created_at", { ascending: false }).limit(100);
  if (error) throw Object.assign(new Error(error.message.includes("price_alerts") ? "Alerts table missing. Run schema_v26.sql in Supabase." : error.message), { status: 500 });
  return data || [];
}

async function create(db, userId, input) {
  const pair = String(input.pair || ""), price = Number(input.price);
  if (!PAIR_RE.test(pair)) throw Object.assign(new Error("Invalid pair"), { status: 400 });
  if (!(price > 0)) throw Object.assign(new Error("Enter a valid price"), { status: 400 });
  const q = Mk.getQuote(pair);
  const dir = input.dir === "above" || input.dir === "below" ? input.dir : q ? (price >= q.bid ? "above" : "below") : "above";
  const { count } = await db.from("price_alerts").select("id", { count: "exact", head: true }).eq("user_id", userId).is("fired_at", null);
  if ((count || 0) >= 50) throw Object.assign(new Error("You have 50 active alerts. Remove some first."), { status: 400 });
  const { data, error } = await db.from("price_alerts").insert({ user_id: userId, pair, price, dir, note: input.note ? String(input.note).slice(0, 120) : null }).select("*").single();
  if (error) throw Object.assign(new Error(error.message.includes("price_alerts") ? "Alerts table missing. Run schema_v26.sql in Supabase." : error.message), { status: 500 });
  bust();
  return data;
}

async function remove(db, userId, id) {
  const { error } = await db.from("price_alerts").delete().eq("id", id).eq("user_id", userId);
  if (error) throw Object.assign(new Error(error.message), { status: 500 });
  bust();
  return { ok: true };
}

async function active(db) {
  if (Date.now() - cache.at < 20000) return cache.rows;
  try {
    const { data, error } = await db.from("price_alerts").select("id,user_id,pair,price,dir,note").is("fired_at", null).limit(500);
    cache = { at: Date.now(), rows: error ? [] : data || [] };
  } catch { cache = { at: Date.now(), rows: [] }; }
  return cache.rows;
}
async function pairs(db) { return [...new Set((await active(db)).map((a) => a.pair))].slice(0, 20); }

// pure: which alerts have crossed given the current quotes
function crossed(rows, quoteOf) {
  return rows.filter((a) => {
    const q = quoteOf(a.pair);
    if (!q || q.state && q.state !== "live" || q.bid == null) return false;
    return a.dir === "above" ? q.bid >= Number(a.price) : q.bid <= Number(a.price);
  });
}

async function check(db) {
  const rows = await active(db);
  if (!rows.length) return 0;
  const hit = crossed(rows, (p) => (Mk.quoteState(p) === "live" ? Mk.getQuote(p) : null));
  for (const a of hit) {
    cache.rows = cache.rows.filter((x) => x.id !== a.id); // never fire twice
    const { error } = await db.from("price_alerts").update({ fired_at: new Date().toISOString() }).eq("id", a.id).is("fired_at", null);
    if (error) continue;
    try {
      const { data: cfg } = await db.from("scanner_config").select("telegram_enabled, telegram_chat_id").eq("user_id", a.user_id).maybeSingle();
      if (cfg?.telegram_enabled && cfg.telegram_chat_id) await sendTelegramMessage(cfg.telegram_chat_id, `*Price alert* ${a.pair} went ${a.dir} ${a.price}${a.note ? `\n${String(a.note).replace(/[_*`\[]/g, " ")}` : ""}`);
    } catch (e) { console.warn("[alerts] telegram:", e.message); }
  }
  return hit.length;
}

module.exports = { list, create, remove, check, pairs, crossed };
