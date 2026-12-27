import { Link } from "react-router-dom";
import { ShieldCheck, ShieldAlert } from "lucide-react";
import { useDiscipline } from "./useDiscipline";

// Sidebar: how many of your safeguards are switched on. Click goes to the first one that is missing.
export default function ProtectionMeter() {
  const { data } = useDiscipline();
  const p = data?.protection;
  if (!p) return null;
  const missing = p.items.find((i) => !i.done);
  const full = p.done === p.total;
  const locked = data.account && !data.account.tradingAllowed;
  return (
    <Link to={missing ? missing.fix : "/guardrails"} title={missing ? `Next: ${missing.todo || missing.label}` : "All protections on"}
      className={`mt-3 block rounded-xl border px-3 py-2 text-xs ${locked ? "border-bad/60 bg-bad/10" : full ? "border-good/40 bg-good/5" : "border-line bg-panel hover:border-gold"}`}>
      <div className="flex items-center gap-2">
        {full ? <ShieldCheck size={14} className="text-good" /> : <ShieldAlert size={14} className="text-gold" />}
        <span className="font-medium flex-1">{locked ? "Trading locked" : full ? "Protection ready" : "Protection"}</span>
        <span className="text-muted">{p.done}/{p.total}</span>
      </div>
      <div className="mt-1.5 h-1.5 rounded-full bg-line overflow-hidden"><div className={`h-full ${full ? "bg-good" : "bg-gold"}`} style={{ width: `${(p.done / p.total) * 100}%` }} /></div>
      {missing && <p className="mt-1 text-muted truncate">Next: {missing.todo || missing.label}</p>}
    </Link>
  );
}
