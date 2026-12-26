// Linked MT5 accounts + execution switch.
const express = require("express");
const Relay = require("../lib/relay");

module.exports = function brokerRouter(db) {
  const r = express.Router();
  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => res.status(e.status || 500).json({ error: e.message || String(e) }));
  const bad = (m, s = 400) => Object.assign(new Error(m), { status: s });
  const mine = async (req) => {
    const { data } = await db.from("broker_accounts").select("*").eq("id", req.params.id).eq("user_id", req.user.id).maybeSingle();
    if (!data) throw bad("Account not found", 404);
    return data;
  };

  r.get("/status", wrap(async (req, res) => {
    const { data, error } = await db.from("broker_accounts").select("*").eq("user_id", req.user.id).order("created_at", { ascending: true });
    if (error) throw bad(error.message, 500);
    const b = Relay.bridgeAccount();
    const relay = await Relay.resolve(db, req.user.id);
    const { data: open } = await db.from("paper_positions").select("id").eq("user_id", req.user.id).in("status", ["open", "pending"]).not("relay_state", "is", null);
    res.json({
      accounts: data || [], bridge: b ? { login: b.login, server: b.server, name: b.name, mode: b.mode, balance: b.balance, equity: b.equity, currency: b.currency, tradeAllowed: b.tradeAllowed } : null,
      executing: !!relay.active, blocked: relay.blocked || null, relayOpenCount: (open || []).length,
    });
  }));

  r.post("/accounts", wrap(async (req, res) => {
    const login = String(req.body?.login || "").trim();
    if (!/^\d{4,12}$/.test(login)) throw bad("MT5 login must be the account number (digits only)");
    const mode = req.body?.mode === "live" ? "live" : "demo";
    const row = { user_id: req.user.id, login, label: String(req.body?.label || "").slice(0, 40) || `MT5 ${login}`, server: String(req.body?.server || "").slice(0, 60), mode };
    const { data: dup } = await db.from("broker_accounts").select("id").eq("user_id", req.user.id).eq("login", login).maybeSingle();
    if (dup) throw bad("That login is already linked");
    const { data, error } = await db.from("broker_accounts").insert(row).select("*").single();
    if (error) throw bad(/duplicate|unique/i.test(error.message) ? "That login is already linked" : error.message);
    res.status(201).json({ account: data });
  }));

  r.delete("/accounts/:id", wrap(async (req, res) => {
    const a = await mine(req);
    const { data: open } = await db.from("paper_positions").select("id").eq("user_id", req.user.id).in("status", ["open", "pending"]).eq("relay_login", String(a.login));
    if ((open || []).length) throw bad("This account still has open or pending orders from the Terminal. Close them first.", 409);
    await db.from("broker_accounts").delete().eq("id", a.id);
    res.json({ ok: true });
  }));

  // Arm = orders from the Terminal go to this MT5 account. Only one account can be armed.
  r.post("/accounts/:id/arm", wrap(async (req, res) => {
    const a = await mine(req);
    const armed = !!req.body?.armed;
    if (armed) {
      if (a.mode === "live" && !a.live_unlocked) throw bad("Unlock this live account first", 422);
      const b = Relay.bridgeAccount();
      if (!b) throw bad("The MT5 bridge is not running, so the account cannot be verified. Start the bridge first.", 409);
      if (b.login !== String(a.login)) throw bad(`MT5 is currently logged into ${b.login}, not ${a.login}. Log into ${a.login} in the MT5 terminal first.`, 409);
      if (b.mode !== a.mode) throw bad(`MT5 says this is a ${b.mode} account, but it is saved as ${a.mode}. Remove it and add it again with the right type.`, 409);
      await db.from("broker_accounts").update({ armed: false }).eq("user_id", req.user.id).neq("id", a.id);
    } else {
      const { data: open } = await db.from("paper_positions").select("id").eq("user_id", req.user.id).in("status", ["open", "pending"]).eq("relay_login", String(a.login));
      if ((open || []).length) throw bad("There are open MT5 positions from the Terminal. Close them first, so the app does not lose track of them.", 409);
    }
    const { data } = await db.from("broker_accounts").update({ armed }).eq("id", a.id).select("*").single();
    res.json({ account: data });
  }));

  r.post("/accounts/:id/unlock-live", wrap(async (req, res) => {
    const a = await mine(req);
    if (a.mode !== "live") throw bad("Only live accounts need unlocking");
    if (req.body?.confirm !== "I TRADE LIVE") throw bad('Type exactly: I TRADE LIVE', 422);
    const { data } = await db.from("broker_accounts").update({ live_unlocked: true }).eq("id", a.id).select("*").single();
    res.json({ account: data });
  }));
  r.post("/accounts/:id/lock-live", wrap(async (req, res) => {
    const a = await mine(req);
    const { data } = await db.from("broker_accounts").update({ live_unlocked: false, armed: false }).eq("id", a.id).select("*").single();
    res.json({ account: data });
  }));
  return r;
};
