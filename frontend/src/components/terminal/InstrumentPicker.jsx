import { useEffect, useMemo, useRef, useState } from "react";
import { Search, Star, X } from "lucide-react";

const CATS = ["Favorites", "All", "Forex", "Indices", "Metals", "Energies", "Crypto", "Stocks", "Other"];
const MAX_ROWS = 150;

export default function InstrumentPicker({ bridge, instruments, counts, ready, favs, onToggleFav, onPick, onClose, current }) {
  const [cat, setCat] = useState(favs.length ? "Favorites" : "Forex");
  const [q, setQ] = useState("");
  const inputRef = useRef(null);
  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (term) { // searching looks through every category, like TradingView
      return instruments.filter((i) => i.symbol.toLowerCase().includes(term) || (i.description || "").toLowerCase().includes(term));
    }
    if (cat === "Favorites") {
      const byName = new Map(instruments.map((i) => [i.symbol, i]));
      return favs.map((f) => byName.get(f) || { symbol: f, description: "", category: "—" });
    }
    return cat === "All" ? instruments : instruments.filter((i) => i.category === cat);
  }, [instruments, cat, q, favs]);

  return (
    <div className="tm-modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="tm-picker" role="dialog" aria-label="Choose instrument">
        <div className="tm-picker-head">
          <b>Symbol search</b>
          <button className="tm-x" onClick={onClose} title="Close (Esc)"><X size={16} /></button>
        </div>
        <label className="tm-search">
          <Search size={15} />
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search symbol or name, e.g. EURUSD, gold, nasdaq, bitcoin" />
        </label>
        <div className="tm-cats">
          {CATS.map((c) => (
            <button key={c} className={cat === c ? "on" : ""} onClick={() => setCat(c)}>
              {c}{c === "Favorites" ? ` ${favs.length}` : c === "All" ? ` ${instruments.length}` : counts?.[c] != null ? ` ${counts[c]}` : ""}
            </button>
          ))}
        </div>
        <div className="tm-plist">
          {!ready && (
            <div className="tm-empty-box">
              {bridge?.version === "old"
                ? "Your bridge is running the OLD version, which cannot send the full instrument list. Close the bridge window, copy the new fetch_and_push.py into your python-bridge folder (replace the old one), then start Discipline_Bridge.bat again."
                : !bridge?.version || bridge.seenSecAgo > 30
                  ? "The bridge is not sending data. Start Discipline_Bridge.bat on your Desktop and keep MetaTrader 5 open and logged in."
                  : "Bridge connected. The instrument list is on its way (it can take up to 10 seconds)..."}
            </div>
          )}
          {q.trim() && !rows.some((i) => i.symbol.toLowerCase() === q.trim().toLowerCase()) && (
            <div className="tm-prow manual" onClick={() => { onPick(q.trim()); onToggleFav && !favs.includes(q.trim()) && onToggleFav(q.trim()); onClose(); }}>
              <span /><b>{q.trim()}</b><span className="desc">Use this exact MT5 symbol name and add it to favourites</span><span className="cat">manual</span>
            </div>
          )}
          {ready && rows.length === 0 && !q.trim() && <div className="tm-empty-box">{cat === "Favorites" ? "No favourites yet. Click the star next to any instrument." : "No instruments in this category."}</div>}
          {rows.slice(0, MAX_ROWS).map((i) => (
            <div key={i.symbol} className={`tm-prow ${i.symbol === current ? "cur" : ""}`} onClick={() => { onPick(i.symbol); onClose(); }}>
              <button className={`tm-star ${favs.includes(i.symbol) ? "on" : ""}`} title="Add / remove favourite" onClick={(e) => { e.stopPropagation(); onToggleFav(i.symbol); }}>
                <Star size={14} fill={favs.includes(i.symbol) ? "currentColor" : "none"} />
              </button>
              <b>{i.symbol}</b>
              <span className="desc">{i.description}</span>
              <span className="cat">{i.category}</span>
            </div>
          ))}
          {rows.length > MAX_ROWS && <div className="tm-empty-box">Showing the first {MAX_ROWS} of {rows.length}. Type in the search box to narrow it down.</div>}
        </div>
      </div>
    </div>
  );
}
