import { useState } from "react";
import { supabase } from "../lib/supabaseClient";
import { LogIn, UserPlus, ShieldCheck, Radar, LineChart, Lock } from "lucide-react";
import Logo from "../components/Logo";

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState("signin"); // 'signin' | 'signup'
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (mode === "signin") {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
      } else {
        const { error } = await supabase.auth.signUp({ email, password });
        if (error) throw error;
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const perks = [[ShieldCheck, "Guardrails that stop emotional trades", "text-emerald-300 bg-emerald-400/15"], [Radar, "A-grade setup scanner across your pairs", "text-sky-300 bg-sky-400/15"], [LineChart, "Journal and reports that show your real edge", "text-amber-300 bg-amber-400/15"], [Lock, "Private. Only you can sign in", "text-rose-300 bg-rose-400/15"]];
  return (
    <div className="min-h-screen grid lg:grid-cols-2">
      <div className="hidden lg:flex flex-col justify-center gap-8 p-16 border-r border-line bg-panel/40">
        <Logo size={52} />
        <h1 className="text-4xl font-extrabold tracking-tight leading-tight">Trade the plan.<br /><span className="brand-text">Protect the edge.</span></h1>
        <div className="space-y-3">
          {perks.map(([Icon, t, c]) => (
            <p key={t} className="flex items-center gap-3 text-sm text-muted"><span className={`nav-icon ${c}`}><Icon size={16} /></span>{t}</p>
          ))}
        </div>
      </div>
      <div className="flex items-center justify-center px-4 py-10">
      <form onSubmit={handleSubmit} className="card w-full max-w-sm space-y-4">
        <div className="lg:hidden mb-2"><Logo /></div>
        <div>
          <h2 className="text-xl font-bold">{mode === "signin" ? "Welcome back" : "Create your account"}</h2>
          <p className="text-sm text-muted">Your personal trading system.</p>
        </div>
        <div>
          <label className="label">Email</label>
          <input
            className="input"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div>
          <label className="label">Password</label>
          <input
            className="input"
            type="password"
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>

        {error && <p className="text-bad text-sm">{error}</p>}

        <button type="submit" disabled={busy} className="btn-primary w-full flex items-center justify-center gap-2">
          {mode === "signin" ? <LogIn size={16} /> : <UserPlus size={16} />}
          {mode === "signin" ? "Sign in" : "Create account"}
        </button>

        <button
          type="button"
          onClick={() => setMode(mode === "signin" ? "signup" : "signin")}
          className="text-xs text-muted hover:text-gold w-full text-center"
        >
          {mode === "signin" ? "First time? Create an account" : "Already have an account? Sign in"}
        </button>
      </form>
      </div>
    </div>
  );
}
