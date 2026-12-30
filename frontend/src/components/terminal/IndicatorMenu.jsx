import { useState } from "react";
import { Activity, X } from "lucide-react";
import { INDICATORS, SLOT_COUNT, defaultParams } from "../../lib/indicators";

const KEY = "term_ind_slots";
export const loadSlots = () => {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (Array.isArray(s) && s.length === SLOT_COUNT) {
      // KRYPT v5.2: settings saved before v41 hold the old "everything on" defaults, so reset them once to the new defaults
      return s.map((x) => (x.type === "krypt52" && !(x.params && x.params.v >= 3) ? { ...x, params: { ...defaultParams("krypt52"), v: 3 } } : x));
    }
  } catch { /* default */ }
  return Array.from({ length: SLOT_COUNT }, () => ({ type: "", on: false, params: {}, color: "" }));
};
export const saveSlots = (s) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ } };

export default function IndicatorMenu({ slots, setSlots }) {
  const [open, setOpen] = useState(false);
  const active = slots.filter((s) => s.on && s.type).length;
  const set = (i, patch) => { const next = slots.map((s, j) => (j === i ? { ...s, ...patch } : s)); setSlots(next); saveSlots(next); };
  const pick = (i, type) => set(i, type ? { type, on: true, params: { ...defaultParams(type), ...(type === "krypt52" ? { v: 3 } : {}) }, color: INDICATORS[type].color } : { type: "", on: false, params: {}, color: "" });

  return (
    <div className="tm-ind">
      <button className={`tm-ind-btn ${active ? "on" : ""}`} onClick={() => setOpen(!open)} title="Indicators">
        <Activity size={14} /> Indicators{active ? ` · ${active}` : ""}
      </button>
      {open && (
        <div className="tm-ind-pop">
          <div className="tm-ind-head"><b>Indicators</b><button onClick={() => setOpen(false)}><X size={14} /></button></div>
          {slots.map((s, i) => {
            const def = INDICATORS[s.type];
            return (
              <div key={i} className="tm-ind-slot">
                <div className="tm-ind-row">
                  <span className="tm-ind-n">{i + 1}</span>
                  <select value={s.type} onChange={(e) => pick(i, e.target.value)}>
                    <option value="">Empty slot</option>
                    {Object.entries(INDICATORS).map(([k, d]) => <option key={k} value={k}>{d.name}</option>)}
                  </select>
                  {def && <input type="color" value={s.color || def.color} onChange={(e) => set(i, { color: e.target.value })} title="Colour" />}
                  {def && <label className="tm-ind-sw"><input type="checkbox" checked={s.on} onChange={(e) => set(i, { on: e.target.checked })} /><span /></label>}
                </div>
                {def && <p className="tm-ind-about">{def.about}</p>}
                {def && def.params.length > 0 && (
                  <details className="tm-ind-det" open={def.params.length <= 3}>
                    <summary>Settings ({def.params.length})</summary>
                    <div className="tm-ind-params">
                      {def.params.map((p) => (
                        <label key={p.k}>{p.label}
                          <input type="number" min={p.min} max={p.max} step={p.step || 1} value={s.params?.[p.k] ?? p.def} onChange={(e) => set(i, { params: { ...s.params, [p.k]: Number(e.target.value) } })} />
                        </label>
                      ))}
                    </div>
                  </details>
                )}
              </div>
            );
          })}
          <p className="tm-ind-foot">3 slots. Settings are saved in this browser and apply to every chart.</p>
        </div>
      )}
    </div>
  );
}
