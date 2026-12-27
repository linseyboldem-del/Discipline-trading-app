import { useEffect, useState } from "react";
import { terminalApi } from "./terminalApi";

// One shared copy of the broker's instrument catalog (every symbol the MT5 bridge reports).
let cache = null, inflight = null;
async function load() {
  if (cache?.ready) return cache;
  if (!inflight) inflight = terminalApi.instruments().then((c) => { cache = c; return c; }).catch(() => ({ instruments: [], ready: false })).finally(() => { inflight = null; });
  return inflight;
}
export function useCatalog() {
  const [c, setC] = useState(cache || { instruments: [], ready: false });
  useEffect(() => { let on = true; load().then((r) => on && setC(r)); return () => { on = false; }; }, []);
  return c;
}

// Names other platforms use -> names brokers commonly use. Only a name that exists in YOUR catalog is ever suggested.
const ALIASES = {
  XAUUSD: ["GOLD", "XAUUSD", "XAUUSDm", "XAUUSD."], XAGUSD: ["SILVER", "XAGUSD", "XAGUSDm"],
  US30: ["US30Cash", "US30", "DJ30", "WS30", "DJI30", "US30.cash"], DJ30: ["US30Cash", "US30"], WS30: ["US30Cash", "US30"],
  NAS100: ["Nasdaq", "US100Cash", "USTEC", "US100", "NAS100.cash", "NDX100"], US100: ["Nasdaq", "US100Cash", "USTEC"], USTEC: ["Nasdaq", "US100Cash"],
  SPX500: ["US500Cash", "SP500", "US500"], US500: ["US500Cash", "SP500"], SP500: ["US500Cash", "US500"],
  GER40: ["GER40Cash", "DE40", "DE40Cash", "DAX40"], DE40: ["GER40Cash", "GER40"], DAX: ["GER40Cash", "GER40"], DAX40: ["GER40Cash"],
  UK100: ["UK100Cash", "FTSE100"], FTSE100: ["UK100Cash"], JP225: ["JP225Cash", "NIKKEI225"],
  BTC: ["BTCUSD"], ETH: ["ETHUSD"], WTI: ["OILCash", "USOIL", "WTI"], USOIL: ["OILCash", "WTI"], BRENT: ["BRENTCash", "UKOIL"], UKOIL: ["BRENTCash"],
};
export function resolveSymbol(name, instruments) {
  const n = String(name || "").trim(); if (!n || !instruments?.length) return null;
  const byLower = new Map(instruments.map((i) => [i.symbol.toLowerCase(), i.symbol]));
  if (byLower.has(n.toLowerCase())) return byLower.get(n.toLowerCase());
  for (const a of ALIASES[n.toUpperCase()] || []) if (byLower.has(a.toLowerCase())) return byLower.get(a.toLowerCase());
  const starts = instruments.filter((i) => i.symbol.toLowerCase().startsWith(n.toLowerCase()));
  return starts.length === 1 ? starts[0].symbol : null;
}
