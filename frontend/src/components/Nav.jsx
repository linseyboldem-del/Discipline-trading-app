import { NavLink } from "react-router-dom";
import { LayoutDashboard, NotebookPen, ShieldCheck, Brain, Settings, LogOut, CandlestickChart, Radar, Sun, Moon, Sunrise, Newspaper, Lock, BookOpen, HeartPulse, Sparkles, GraduationCap } from "lucide-react";
import { supabase } from "../lib/supabaseClient";
import { useTheme } from "../lib/ThemeContext";

const groups = [
  { title: "Trade", links: [
    { to: "/today", label: "Today", icon: Sunrise },
    { to: "/terminal", label: "Terminal", icon: CandlestickChart, accent: true },
    { to: "/signals", label: "Signals", icon: Radar },
    { to: "/checklist", label: "Pre-Trade Check", icon: ShieldCheck },
    { to: "/news", label: "News", icon: Newspaper },
  ] },
  { title: "Review", links: [
    { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true },
    { to: "/journal", label: "Journal", icon: NotebookPen },
    { to: "/coach", label: "AI Coach", icon: Brain },
    { to: "/reports", label: "Reports", icon: Sparkles },
  ] },
  { title: "System", links: [
    { to: "/guardrails", label: "Guardrails", icon: Lock },
    { to: "/settings", label: "Rules & Settings", icon: Settings },
  ] },
  { title: "Grow", links: [
    { to: "/notebook", label: "Notebook", icon: BookOpen },
    { to: "/sanctuary", label: "Sanctuary", icon: HeartPulse },
    { to: "/academy", label: "Academy", icon: GraduationCap },
  ] },
];

export default function Nav() {
  const { theme, toggleTheme } = useTheme();

  return (
    <nav className="w-56 shrink-0 border-r border-line h-screen sticky top-0 flex flex-col p-4">
      <div className="mb-8 px-2 flex items-start justify-between">
        <div>
          <h1 className="text-lg font-bold text-gold">Discipline</h1>
          <p className="text-xs text-muted">Personal trading system</p>
        </div>
        <button
          onClick={toggleTheme}
          title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          className="p-1.5 rounded-lg border border-line text-muted hover:text-gold hover:border-gold transition-colors"
        >
          {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
        </button>
      </div>

      <div className="flex flex-col gap-5 flex-1 overflow-y-auto">
        {groups.map((g) => (
          <div key={g.title}>
            <p className="px-3 mb-1 text-[10px] uppercase tracking-wider text-muted">{g.title}</p>
            <div className="flex flex-col gap-1">
              {g.links.map(({ to, label, icon: Icon, end, accent }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  className={({ isActive }) =>
                    `flex items-center gap-2 px-3 py-2 rounded-lg text-sm ${
                      isActive ? "bg-gold text-black font-medium" : accent ? "text-gold border border-gold/40 hover:bg-panel" : "text-muted hover:bg-panel"
                    }`
                  }
                >
                  <Icon size={16} />
                  {label}
                </NavLink>
              ))}
            </div>
          </div>
        ))}
      </div>

      <button
        onClick={() => supabase.auth.signOut()}
        className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-muted hover:bg-panel"
      >
        <LogOut size={16} />
        Sign out
      </button>
    </nav>
  );
}
