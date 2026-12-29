// MT5 execution relay. The paper engine stays the gatekeeper (every guardrail still runs);
// when an MT5 account is armed the accepted order is ALSO queued for the bridge, which sends it
// to the terminal. MT5 is then the source of truth for fills and for SL/TP exits.
const M = require("./paperMath");

const CMD_TTL_MS = 45 * 1000;      // a command the bridge does not pick up in time is dropped, never executed late
const SENT_TIMEOUT_MS = 90 * 1000; // no result after this long: give up and tell the user to check MT5
const BRIDGE_FRESH_MS = 30 * 1000;

let bridgeAcc = null; // { ...account, at }
function setBridgeAccount(a) {
  if (!a || typeof a !== "object") return;
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  bridgeAcc = {
    login: String(a.login ?? ""), server: String(a.server || ""), name: String(a.name || ""), currency: String(a.currency || ""),
    mode: a.trade_mode === "real" ? "live" : "demo", tradeMode: String(a.trade_mode || ""), tradeAllowed: a.trade_allowed !== false,
    balance: num(a.balance), equity: num(a.equity), leverage: num(a.leverage), at: Date.now(),
  };
}
const bridgeAccount = () => (bridgeAcc && Date.now() - bridgeAcc.at < BRIDGE_FRESH_MS ? bridgeAcc : null);
const _reset = () => { bridgeAcc = null; };

// What happens to an order for this user right now?
//   { active:false }                      -> paper only
//   { active:true, account, bridge, ... } -> relay to MT5
//   { blocked:"reason" }                  -> an account is armed but it is unsafe to send; refuse the order
async function resolve(db, userId) {
  let rows = [];
  try { const r = await db.from("broker_accounts").select("*").eq("user_id", userId).eq("armed", true); rows = r.data || []; } catch { return { active: false }; }
  const acc = rows[0];
  if (!acc) return { active: false };
  if (process.env.DISABLE_EXECUTION === "1") return { blocked: "Trade execution is switched off on the server (DISABLE_EXECUTION=1 on Render). Remove it to trade again." };
  const b = bridgeAccount();
  if (!b) return { blocked: "MT5 execution is armed but the bridge is offline. Start the bridge, or disarm MT5 on the Broker page to paper trade." };
  if (b.login !== String(acc.login)) return { blocked: `MT5 is logged into account ${b.login} but ${acc.login} is armed. Switch the MT5 terminal login, or arm the other account.` };
  if (b.mode !== acc.mode) return { blocked: `Account ${acc.login} is saved as ${acc.mode} but MT5 reports a ${b.mode} account. Fix it on the Broker page.` };
  if (acc.mode === "live" && !acc.live_unlocked) return { blocked: "Live account is not unlocked. Unlock it on the Broker page first." };
  if (!b.tradeAllowed) return { blocked: "MT5 has trading disabled (AutoTrading is off in the terminal)." };
  return { active: true, account: acc, bridge: b, live: acc.mode === "live", balance: b.balance, equity: b.equity };
}

async function enqueue(db, { userId, positionId, type, payload, relay }) {
  const row = {
    user_id: userId, position_id: positionId, type, payload, login: String(relay.account.login), live: !!relay.live,
    status: "pending", expires_at: new Date(Date.now() + CMD_TTL_MS).toISOString(),
  };
  const { data, error } = await db.from("exec_commands").insert(row).select("*").single();
  if (error) throw new Error(error.message);
  return data;
}

// Bridge picks up commands. Also times out stale ones.
async function claim(db, now = new Date()) {
  if (process.env.DISABLE_EXECUTION === "1") return [];      // kill switch: nothing already queued reaches the bridge either
  const { data: rows } = await db.from("exec_commands").select("*").in("status", ["pending", "sent"]).order("created_at", { ascending: true });
  const out = [];
  for (const c of rows || []) {
    if (c.status === "pending") {
      if (new Date(c.expires_at) <= now) { await fail(db, c, "Expired before the bridge picked it up (bridge slow or offline). Nothing was sent to MT5.", "expired"); continue; }
      const { data: got } = await db.from("exec_commands").update({ status: "sent", sent_at: now.toISOString() }).eq("id", c.id).eq("status", "pending").select("*").maybeSingle();
      if (got) out.push({ id: got.id, type: got.type, login: got.login, live: got.live, expires_at: got.expires_at, ...got.payload });
    } else if (c.sent_at && now - new Date(c.sent_at) > SENT_TIMEOUT_MS) {
      await fail(db, c, "No confirmation from MT5. Open the MT5 Trade tab and check whether this order went through.", "failed");
    }
  }
  return out;
}

async function fail(db, cmd, message, status = "failed") {
  await db.from("exec_commands").update({ status, result: { ok: false, error: message } }).eq("id", cmd.id);
  await onResult(db, cmd, { ok: false, error: message });
}

async function onResult(db, cmd, res) {
  if (!cmd.position_id) return;
  const { data: pos } = await db.from("paper_positions").select("*").eq("id", cmd.position_id).maybeSingle();
  if (!pos) return;
  if (cmd.type === "open") {
    if (res.ok) {
      const price = Number(res.price) || Number(pos.entry_price);
      const lots = Number(res.volume) || Number(pos.lots);
      const { data: opened } = await db.from("paper_positions").update({
        status: "open", entry_price: price, lots, opened_at: new Date().toISOString(), mt5_ticket: res.ticket, relay_state: "live", relay_error: null,
      }).eq("id", pos.id).eq("status", "pending").select("*").maybeSingle();
      if (opened) { const id = await require("./paperEngine").journalOpenExported(db, opened, new Date()); if (id) await db.from("paper_positions").update({ trade_id: id }).eq("id", pos.id); }
    } else {
      await db.from("paper_positions").update({ status: "cancelled", relay_state: "failed", relay_error: String(res.error || "MT5 rejected the order").slice(0, 300) }).eq("id", pos.id).eq("status", "pending");
    }
  } else if (cmd.type === "close") {
    if (res.ok) await require("./paperEngine").applyRelayClose(db, pos, res, cmd.payload || {});
    else await db.from("paper_positions").update({ relay_state: "live", relay_error: String(res.error || "Close failed").slice(0, 300) }).eq("id", pos.id).eq("status", "open");
  } else if (cmd.type === "modify") {
    if (res.ok) await db.from("paper_positions").update({ relay_error: null }).eq("id", pos.id);
    else {
      const prev = (cmd.payload || {}).prev || {};
      await db.from("paper_positions").update({ stop_loss: prev.sl ?? pos.stop_loss, take_profit: prev.tp ?? pos.take_profit, relay_error: ("Stop/target change was rejected by MT5: " + (res.error || "")).slice(0, 300) }).eq("id", pos.id);
    }
  }
}

async function applyResults(db, results) {
  let n = 0;
  for (const r of Array.isArray(results) ? results : []) {
    const { data: cmd } = await db.from("exec_commands").select("*").eq("id", r.id).maybeSingle();
    if (!cmd || !["sent", "pending"].includes(cmd.status)) continue; // already settled: ignore duplicates
    const ok = !!r.ok;
    const { data: upd } = await db.from("exec_commands").update({ status: ok ? "done" : "failed", result: r }).eq("id", cmd.id).in("status", ["sent", "pending"]).select("id").maybeSingle();
    if (!upd) continue;
    await onResult(db, cmd, r); n++;
  }
  return n;
}

// Tickets whose closing the bridge should look for (SL/TP hit or closed by hand inside MT5).
async function watchTickets(db) {
  const { data } = await db.from("paper_positions").select("mt5_ticket").eq("status", "open").not("mt5_ticket", "is", null);
  return (data || []).map((p) => Number(p.mt5_ticket)).filter(Boolean).slice(0, 50);
}

async function applyClosedDeals(db, deals) {
  let n = 0;
  for (const d of Array.isArray(deals) ? deals : []) {
    const { data: pos } = await db.from("paper_positions").select("*").eq("mt5_ticket", d.ticket).eq("status", "open").maybeSingle();
    if (!pos) continue;
    if (await require("./paperEngine").applyRelayClose(db, pos, { price: d.price, profit: d.profit, reason: d.reason }, {})) n++;
  }
  return n;
}

module.exports = { setBridgeAccount, bridgeAccount, resolve, enqueue, claim, applyResults, watchTickets, applyClosedDeals, _reset, CMD_TTL_MS };
