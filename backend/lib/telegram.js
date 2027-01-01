// Minimal Telegram Bot API wrapper. Create a bot via @BotFather, put the
// token in TELEGRAM_BOT_TOKEN, and the user's chat_id goes in their
// scanner_config row (get it by messaging the bot once and calling
// https://api.telegram.org/bot<token>/getUpdates).

async function sendTelegramMessage(chatId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.warn("[telegram] TELEGRAM_BOT_TOKEN not set, skipping send.");
    return { skipped: true };
  }
  if (!chatId) {
    console.warn("[telegram] No chat_id configured for this user, skipping send.");
    return { skipped: true };
  }

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: "Markdown" }),
  });

  if (!res.ok) {
    const body = await res.text();
    console.error("[telegram] send failed:", res.status, body);
    return { ok: false };
  }
  return { ok: true };
}

const esc = (t) => String(t).replace(/[_*`\[]/g, " ");
function formatSignalMessage(sig) {
  const long = sig.direction === "bullish", p = sig.plan || {};
  const lines = [
    `*${long ? "BUY" : "SELL"} ${sig.reasoning?.plan?.entryType === "market" ? "MARKET" : "LIMIT"} · ${sig.pair} · Grade ${sig.grade}* (score ${sig.reasoning?.score ?? "?"}/${sig.reasoning?.scoreMax ?? 12})`,
    `Zone: ${p.zone?.[0]}–${p.zone?.[1]} (${esc(p.zoneType || "")})`,
    `Entry (${sig.reasoning?.plan?.entryType === "market" ? "market, price already touched the zone" : "limit"}): *${sig.entry}*`,
    `Stop loss: *${sig.stopLoss}*  (${p.riskATR} ATR risk)`,
    p.tp1 ? `TP1: ${p.tp1.price} (1R)` : null,
    p.tp2 ? `TP2: ${p.tp2.price} (${p.tp2.rr}R · ${esc(p.tp2.basis)})` : null,
    p.tp3 ? `TP3: ${p.tp3.price} (${p.tp3.rr}R · ${esc(p.tp3.basis)})` : null,
    sig.aiTag ? `*${esc(sig.aiTag)}*` : null,
    sig.newsRisk ? `⚠ News risk: ${esc(sig.newsRisk.currency)} ${esc(sig.newsRisk.title)} within 60 min — consider waiting.` : null,
    "",
    `Why: ${esc((sig.confluences || []).slice(0, 5).join(" · "))}`,
    `Session: ${esc(sig.session)} · HTF: ${esc(sig.htfBias)}`,
    sig.state === "active" ? "_Price is already inside the zone — entry is live._" : "_Pending: wait for price to retrace into the zone. Cancel if it closes through the zone first._",
    `_Plan expires after ${p.validBars} candles._`,
  ].filter((x) => x !== null);
  return lines.join("\n");
}
function formatFillMessage(sig, plan) {
  return `*ENTRY FILLED · ${sig.pair} ${sig.direction === "long" ? "BUY" : "SELL"}* (Grade ${sig.grade})\nPrice reached ${sig.entry}. SL ${sig.stop_loss} · TP1 ${plan.tp1?.price} · TP2 ${plan.tp2?.price}`;
}
function formatOutcomeMessage(sig, lc) {
  return `*RESULT · ${sig.pair}* ${esc(lc.state.toUpperCase())}  ${lc.resultR >= 0 ? "+" : ""}${lc.resultR}R`;
}

module.exports = { sendTelegramMessage, formatSignalMessage, formatFillMessage, formatOutcomeMessage };
