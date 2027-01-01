import { useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { Rewind, LayoutDashboard, NotebookPen, ShieldCheck, Brain, Settings, LogOut, CandlestickChart, Radar, Sun, Moon, Sunrise, Newspaper, Lock, BookOpen, HeartPulse, Sparkles, GraduationCap, Plug, Bot, Menu, X, FlaskConical, Activity } from "lucide-react";
import { supabase } from "../lib/supabaseClient";
import { useTheme } from "../lib/ThemeContext";
import Logo from "./Logo";
import ProtectionMeter from "./ProtectionMeter";
import InstallApp from "./InstallApp";

// each link gets its own colour so the sidebar reads at a glance
const C = {
  amber: "bg-amber-400/15 text-amber-300", teal: "bg-teal-400/15 text-teal-300", sky: "bg-sky-400/15 text-sky-300", violet: "bg-violet-400/15 text-violet-300",
  rose: "bg-rose-400/15 text-rose-300", emerald: "bg-emerald-400/15 text-emerald-300", orange: "bg-orange-400/15 text-orange-300", pink: "bg-pink-400/15 text-pink-300", slate: "bg-slate-400/15 text-slate-300",
};
const groups = [
  { title: "Trade", links: [
    { to: "/today", label: "Today", icon: Sunrise, c: C.amber },
    { to: "/terminal", label: "Terminal", icon: CandlestickChart, c: C.teal, hot: true },
    { to: "/replay", label: "Bar Replay", icon: Rewind, c: C.pink },
    { to: "/signals", label: "Signals", icon: Radar, c: C.sky },
    { to: "/ai", label: "AI Analyst", icon: Bot, c: C.violet },
    { to: "/backtest", label: "Backtest", icon: FlaskConical, c: C.teal },
    { to: "/checklist", label: "Pre-Trade Check", icon: ShieldCheck, c: C.emerald },
    { to: "/news", label: "News", icon: Newspaper, c: C.orange },
  ] },
  { title: "Review", links: [
    { to: "/", label: "Dashboard", icon: LayoutDashboard, c: C.violet, end: true },
    { to: "/journal", label: "Journal", icon: NotebookPen, c: C.sky },
    { to: "/coach", label: "AI Coach", icon: Brain, c: C.pink },
    { to: "/reports", label: "Reports", icon: Sparkles, c: C.amber },
  ] },
  { title: "System", links: [
    { to: "/health", label: "System Health", icon: Activity, c: C.emerald },
    { to: "/broker", label: "Broker", icon: Plug, c: C.teal },
    { to: "/guardrails", label: "Guardrails", icon: Lock, c: C.rose },
    { to: "/settings", label: "Rules & Settings", icon: Settings, c: C.slate },
  ] },
  { title: "Grow", links: [
    { to: "/notebook", label: "Notebook", icon: BookOpen, c: C.emerald },
    { to: "/sanctuary", label: "Sanctuary", icon: HeartPulse, c: C.rose },
    { to: "/academy", label: "Academy", icon: GraduationCap, c: C.violet },
  ] },
];

function NavBody() {
  const { theme, toggleTheme } = useTheme();
  return (
    <>
      <div className="mb-6 px-1 flex items-start justify-between">
        <Logo />
        <button onClick={toggleTheme} title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          className="p-1.5 rounded-lg border border-line text-muted hover:text-gold hover:border-gold transition-colors">
          {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
        </button>
      </div>

      <div className="flex flex-col gap-4 flex-1 overflow-y-auto pr-1">
        {groups.map((g) => (
          <div key={g.title}>
            <p className="px-3 mb-1 text-[10px] font-bold uppercase tracking-widest text-muted/70">{g.title}</p>
            <div className="flex flex-col gap-0.5">
              {g.links.map(({ to, label, icon: Icon, end, c, hot }) => (
                <NavLink key={to} to={to} end={end} className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}>
                  <span className={`nav-icon ${c}`}><Icon size={15} /></span>
                  <span className="flex-1">{label}</span>
                  {hot && <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse" />}
                </NavLink>
              ))}
            </div>
          </div>
        ))}
      </div>

      <ProtectionMeter />
      <InstallApp />
      <button onClick={() => supabase.auth.signOut()} className="nav-link mt-3 border border-line">
        <span className="nav-icon bg-slate-400/10 text-muted"><LogOut size={15} /></span>Sign out
      </button>
    </>
  );
}

export default function Nav() {
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  return (
    <>
      <header className="md:hidden fixed top-0 inset-x-0 z-40 h-12 flex items-center justify-between px-3 border-b border-line bg-panel/95 backdrop-blur">
        <button onClick={() => setOpen(true)} aria-label="Open menu" className="p-2 rounded-lg border border-line text-muted"><Menu size={18} /></button>
        <Logo />
        <span className="w-9" />
      </header>
      <nav className="hidden md:flex w-60 shrink-0 border-r border-line h-screen sticky top-0 flex-col p-4 bg-panel/60 backdrop-blur"><NavBody /></nav>
      {open && (
        <div className="md:hidden fixed inset-0 z-50 flex">
          <nav className="w-64 max-w-[80vw] h-full flex flex-col p-4 bg-panel border-r border-line"><NavBody /></nav>
          <button aria-label="Close menu" className="flex-1 bg-black/60" onClick={() => setOpen(false)}><X size={0} /></button>
        </div>
      )}
    </>
  );
}
