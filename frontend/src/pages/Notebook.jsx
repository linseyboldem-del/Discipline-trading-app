import { useEffect, useState } from "react";
import { BookOpen, Pin, Plus, Trash2 } from "lucide-react";
import { supabase } from "../lib/supabaseClient";

const TAGS = ["lesson", "setup", "psychology", "idea", "other"];

export default function Notebook() {
  const [notes, setNotes] = useState([]);
  const [sel, setSel] = useState(null);
  const [q, setQ] = useState("");
  const [tag, setTag] = useState("all");
  const [err, setErr] = useState("");
  const [saved, setSaved] = useState("");

  async function load() {
    const { data, error } = await supabase.from("notes").select("*").order("pinned", { ascending: false }).order("updated_at", { ascending: false });
    if (error) setErr(error.message.includes("notes") ? "The new tables are missing. Run schema_edge.sql in Supabase." : error.message);
    else { setNotes(data); setErr(""); }
  }
  useEffect(() => { load(); }, []);

  async function create() {
    const { data: { user } } = await supabase.auth.getUser();
    const { data, error } = await supabase.from("notes").insert({ user_id: user.id, title: "Untitled note", body: "", tag: "lesson" }).select().single();
    if (error) return setErr(error.message);
    setNotes((n) => [data, ...n]); setSel(data.id);
  }
  const cur = notes.find((n) => n.id === sel);
  const edit = (patch) => setNotes((ns) => ns.map((n) => (n.id === sel ? { ...n, ...patch } : n)));
  async function save(patch = {}) {
    const n = { ...cur, ...patch };
    const { error } = await supabase.from("notes").update({ title: n.title, body: n.body, tag: n.tag, pinned: n.pinned, updated_at: new Date().toISOString() }).eq("id", n.id);
    if (error) setErr(error.message); else { setSaved("Saved"); setTimeout(() => setSaved(""), 1500); }
  }
  async function remove() {
    if (!confirm("Delete this note?")) return;
    await supabase.from("notes").delete().eq("id", sel); setNotes((ns) => ns.filter((n) => n.id !== sel)); setSel(null);
  }
  const list = notes.filter((n) => (tag === "all" || n.tag === tag) && (!q || (n.title + n.body).toLowerCase().includes(q.toLowerCase())));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold flex items-center gap-2"><BookOpen size={20} className="text-gold" /> Notebook</h2>
          <p className="text-sm text-muted">Lessons, setups, psychology notes. Write what you learn so you stop relearning it.</p>
        </div>
        <button className="btn-primary flex items-center gap-1" onClick={create}><Plus size={14} /> New note</button>
      </div>
      {err && <p className="text-bad text-sm">{err}</p>}
      <div className="grid grid-cols-[280px_1fr] gap-4">
        <div className="space-y-2">
          <input className="input" placeholder="Search notes" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="flex flex-wrap gap-1 text-xs">
            {["all", ...TAGS].map((t) => <button key={t} onClick={() => setTag(t)} className={`px-2 py-1 rounded-lg border capitalize ${tag === t ? "bg-gold text-black border-gold" : "border-line text-muted"}`}>{t}</button>)}
          </div>
          <div className="space-y-1 max-h-[65vh] overflow-y-auto">
            {list.length === 0 && <p className="text-sm text-muted p-2">No notes yet.</p>}
            {list.map((n) => (
              <button key={n.id} onClick={() => setSel(n.id)} className={`w-full text-left p-3 rounded-lg border ${sel === n.id ? "border-gold bg-panel" : "border-line hover:bg-panel"}`}>
                <p className="text-sm font-medium flex items-center gap-1">{n.pinned && <Pin size={12} className="text-gold" />}{n.title || "Untitled"}</p>
                <p className="text-xs text-muted truncate">{n.body || "Empty"}</p>
                <p className="text-[10px] text-muted capitalize mt-1">{n.tag} · {new Date(n.updated_at).toLocaleDateString()}</p>
              </button>
            ))}
          </div>
        </div>
        <div className="card space-y-3 min-h-[60vh]">
          {!cur ? <p className="text-muted text-sm">Select a note or create a new one.</p> : (
            <>
              <input className="input !text-lg font-semibold" value={cur.title} onChange={(e) => edit({ title: e.target.value })} onBlur={() => save()} />
              <div className="flex items-center gap-2 text-sm">
                <select className="input !w-auto !py-1 capitalize" value={cur.tag || "other"} onChange={(e) => { edit({ tag: e.target.value }); save({ tag: e.target.value }); }}>{TAGS.map((t) => <option key={t}>{t}</option>)}</select>
                <button className={`px-2 py-1 rounded-lg border flex items-center gap-1 ${cur.pinned ? "border-gold text-gold" : "border-line text-muted"}`} onClick={() => { edit({ pinned: !cur.pinned }); save({ pinned: !cur.pinned }); }}><Pin size={12} /> Pin</button>
                <span className="text-xs text-good">{saved}</span>
                <button className="ml-auto text-muted hover:text-bad" onClick={remove}><Trash2 size={16} /></button>
              </div>
              <textarea className="input min-h-[45vh] font-mono text-sm" value={cur.body} onChange={(e) => edit({ body: e.target.value })} onBlur={() => save()} placeholder="Write here..." />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
