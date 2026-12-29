import { createContext, useContext, useEffect, useState } from "react";
import { supabase } from "./supabaseClient";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // never stay on "Loading..." forever: if restoring the saved session fails or hangs, fall back to the sign-in page
    const giveUp = setTimeout(() => setLoading(false), 12000);
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
    }).catch((e) => console.warn("session restore failed:", e?.message)).finally(() => { clearTimeout(giveUp); setLoading(false); });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession);
    });

    return () => listener.subscription.unsubscribe();
  }, []);

  return (
    <AuthContext.Provider value={{ session, loading, user: session?.user ?? null }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
