import { useMemo } from "react";
import { Plus } from "lucide-react";
import { useCatalog, resolveSymbol } from "../lib/useCatalog";

// Common names. Each one is matched against YOUR broker's own symbol list, so only symbols that really exist are offered.
const GROUPS = [
  ["Forex majors", ["EURUSD", "GBPUSD", "USDJPY", "USDCHF", "USDCAD", "AUDUSD", "NZDUSD"]],
  ["Forex crosses (big London moves)", ["GBPJPY", "EURJPY", "EURGBP", "AUDJPY", "CADJPY", "GBPAUD", "EURAUD", "NZDJPY"]],
  ["Metals and oil", ["XAUUSD", "XAGUSD", "WTI"]],
  ["Indices", ["US30", "NAS100", "US500", "GER40", "UK100", "JP225"]],
  ["Crypto (trades 24/7)", ["BTC", "ETH"]],
];
// A balanced starter set: spread over sessions and asset types so entries come from different markets
const STARTER = ["EURUSD", "GBPUSD", "USDJPY", "USDCAD", "AUDUSD", "GBPJPY", "EURJPY", "XAUUSD", "XAGUSD", "US30", "NAS100", "US500", "GER40", "BTC"];

export default function RecommendedPairs({ current, onAdd, max = 40 }) {
  const { instruments, ready } = useCatalog();
  const have = useMemo(() => new Set(current.map((x) => x.toLowerCase())), [current]);
  const resolve = (names) => names.map((n) => [n, resolveSymbol(n, instruments)]);
  const room = Math.max(0, max - current.length);

  if (!ready) return <p className="text-xs text-muted">Start the bridge so I can match common pairs to your broker's exact symbol names, then they appear here.</p>;

  const add = (syms) => onAdd([...new Set(syms)].filter((s) => s && !have.has(s.toLowerCase())).slice(0, room));
  const starter = resolve(STARTER).map(([, s]) => s).filter(Boolean);
  const starterNew = starter.filter((s) => !have.has(s.toLowerCase()));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn-secondary flex items-center gap-1" disabled={starterNew.length === 0 || room === 0} onClick={() => add(starter)}>
          <Plus size={14} /> Add a balanced starter set ({starterNew.length} new)
        </button>
        <span className="text-xs text-muted">{current.length} of {max} pairs in use. More pairs means more setups, but many of them move together (all the USD pairs, all the indices), so they are fewer independent chances than the number suggests.</span>
      </div>
      {GROUPS.map(([title, names]) => {
        const rs = resolve(names), found = rs.filter(([, s]) => s), todo = found.filter(([, s]) => !have.has(s.toLowerCase())), missing = rs.filter(([, s]) => !s).map(([n]) => n);
        return (
          <div key={title}>
            <div className="flex items-center gap-2 mb-1">
              <p className="text-xs text-muted uppercase">{title}</p>
              {todo.length > 1 && room > 0 && <button type="button" className="text-xs text-gold hover:underline" onClick={() => add(todo.map(([, s]) => s))}>add all {todo.length}</button>}
            </div>
            <div className="flex flex-wrap gap-2">
              {found.map(([n, s]) => (have.has(s.toLowerCase())
                ? <span key={n} className="px-2.5 py-1 rounded-full border border-line text-sm text-muted">{s} ✓</span>
                : <button type="button" key={n} disabled={room === 0} onClick={() => add([s])} className="px-2.5 py-1 rounded-full border border-gold text-gold text-sm hover:bg-white/5 disabled:opacity-40">+ {s}</button>))}
              {missing.length > 0 && <span className="text-xs text-muted self-center">not on your broker: {missing.join(", ")}</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
