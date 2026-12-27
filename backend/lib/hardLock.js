// Hard lock: once a limit is breached (daily loss, profit target, loss streak, weekly loss, trade count) the account
// stays locked until the next trading day, even if you raise the limit in Settings. Stored in discipline_locks;
// if that table has not been created yet, limits still enforce themselves, there is just no memory of the lock.
const G = require("./guardrails");

const dayKey = (now, tz) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

async function getLock(db, userId, day) {
  try {
    const { data, error } = await db.from("discipline_locks").select("reason, created_at").eq("user_id", userId).eq("day", day).maybeSingle();
    if (error) return null;
    return data || null;
  } catch { return null; }
}
async function setLock(db, userId, day, reason) {
  try { await db.from("discipline_locks").upsert({ user_id: userId, day, reason }, { onConflict: "user_id,day", ignoreDuplicates: true }); } catch { /* table missing */ }
}

// returns { reasons, lock } where reasons has the lock message first when the lock is active
async function apply(db, userId, { edge, now, tz, reasons }) {
  const e = G.withDefaults(edge);
  if (!e.hard_lock) return { reasons, lock: null };
  const day = dayKey(now, tz);
  let lock = await getLock(db, userId, day);
  if (!lock) {
    const hit = reasons.find(G.isLimitReason);
    if (!hit) return { reasons, lock: null };
    await setLock(db, userId, day, hit);
    lock = { reason: hit, created_at: now.toISOString() };
  }
  const msg = `Hard lock: ${lock.reason}. Trading stays locked until tomorrow (${tz}), even if you change the limits.`;
  return { reasons: [msg, ...reasons.filter((r) => r !== lock.reason)], lock: { active: true, reason: lock.reason, since: lock.created_at, day } };
}

module.exports = { apply, dayKey, getLock };
