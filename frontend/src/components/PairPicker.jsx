import { useMemo, useRef, useState, useEffect } from "react";
import { Search, Plus } from "lucide-react";
import { useCatalog, resolveSymbol } from "../lib/useCatalog";

// Search the broker's whole catalog (forex, gold, indices, crypto, stocks...) and pick any symbol.
export default function PairPicker({ onPick, exclude = [], placeholder = "Search any symbol: gold, nasdaq, EURUSD, bitcoin...", buttonLabel = "Add" }) {
  const { instruments, ready } = useCatalog();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    const h = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", h); return () => document.removeEventListener("mousedown", h);
  }, []);
  const rows = useMemo(() => {
    const t = q.trim().toLowerCase(); if (!t) return [];
    const ex = new Set(exclude.map((x) => x.toLowerCase()));
    const hits = instruments.filter((i) => !ex.has(i.symbol.toLowerCase()) && (i.symbol.toLowerCase().includes(t) || (i.description || "").toLowerCase().includes(t)));
    hits.sort((a, b) => (b.symbol.toLowerCase().startsWith(t) ? 1 : 0) - (a.symbol.toLowerCase().startsWith(t) ? 1 : 0) || a.symbol.length - b.symbol.length);
    return hits.slice(0, 40);
  }, [q, instruments, exclude]);

  function pick(sym) { onPick(sym); setQ(""); setOpen(false); }
  function submit() {
    const t = q.trim(); if (!t) return;
    const m = ready ? resolveSymbol(t, instruments) : t; // typed names are matched to the broker's exact spelling
    if (m) pick(m); else if (rows[0]) pick(rows[0].symbol);
  }
  return (
    <div className="relative" ref={box}>
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input className="input w-full" style={{ paddingLeft: 32 }} value={q} placeholder={ready ? placeholder : "Loading your broker's symbols (start the bridge)..."}
            onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } if (e.key === "Escape") setOpen(false); }} />
        </div>
        <button type="button" className="btn-secondary flex items-center gap-1" onClick={submit}><Plus size={14} /> {buttonLabel}</button>
      </div>
      {open && q.trim() && (
        <div className="absolute z-30 mt-1 w-full max-h-72 overflow-auto rounded-lg border border-line bg-[#0b1530] shadow-xl">
          {rows.length === 0 && <p className="p-3 text-sm text-muted">{ready ? "No symbol on your broker matches that." : "The symbol list is not loaded yet. Make sure the bridge is running."}</p>}
          {rows.map((i) => (
            <button type="button" key={i.symbol} onClick={() => pick(i.symbol)} className="w-full text-left px-3 py-2 hover:bg-white/5 flex items-center justify-between gap-3 text-sm">
              <span><b>{i.symbol}</b> <span className="text-muted">{i.description}</span></span>
              <span className="text-xs text-muted shrink-0">{i.category}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
