// Mirrors backend/lib/paperMath.js so the ticket can preview before the server decides.
export const dirSign = (d) => (d === "long" ? 1 : -1);
export const entryFill = (d, q) => (d === "long" ? q.ask : q.bid);
export const exitFill = (d, q) => (d === "long" ? q.bid : q.ask);

export function pnlFor(direction, entry, exit, lots, spec) {
  return (((exit - entry) * dirSign(direction)) / spec.tick_size) * spec.tick_value * lots;
}
export const riskPerLot = (entry, sl, spec) => (Math.abs(entry - sl) / spec.tick_size) * spec.tick_value;

export function lotsForRisk({ balance, riskPct, entry, sl }, spec) {
  const perLot = riskPerLot(entry, sl, spec);
  if (!(perLot > 0) || !(balance > 0) || !(riskPct > 0)) return 0;
  const raw = (balance * riskPct) / 100 / perLot;
  let lots = Math.round(Math.floor(raw / spec.volume_step + 1e-9) * spec.volume_step * 1e8) / 1e8;
  if (lots < spec.volume_min) lots = spec.volume_min;
  if (lots > spec.volume_max) lots = spec.volume_max;
  return lots;
}

export const fmtPrice = (n, spec) => (n == null || isNaN(n) ? "—" : Number(n).toFixed(spec?.digits ?? 2));
export const fmtMoney = (n) =>
  n == null || isNaN(n) ? "—" : `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const fmtSigned = (n) => (n == null || isNaN(n) ? "—" : `${n >= 0 ? "+" : "-"}$${Math.abs(n).toFixed(2)}`);
export const snapToTick = (price, spec) => Math.round(price / spec.tick_size) * spec.tick_size;
