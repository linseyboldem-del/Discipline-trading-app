import { useEffect, useState, useCallback } from "react";
import { supabase } from "./supabaseClient";

// Two signal engines run side by side. "primary" is the redesigned engine and the default; "classic" is the previous logic frozen as a yardstick (slot two will host a new model).
// The ACTIVE engine decides whose signals send alerts, get the AI second opinion and show on the Terminal chart. Both are always stored and comparable.
const KEY = "signal_engine";
export const engineOf = (s) => (typeof s?.model === "string" && s.model.startsWith("classic_") ? "classic" : "primary");
export const ENGINE_LABEL = { primary: "Primary", classic: "Classic" };

export function useActiveEngine() {
  const [engine, setEngine] = useState(() => { try { return localStorage.getItem(KEY) === "classic" ? "classic" : "primary"; } catch { return "primary"; } });
  useEffect(() => {
    let alive = true;
    (async () => {
      const { data: { user } } = await supabase.auth.getUser(); if (!user) return;
      const { data } = await supabase.from("edge_settings").select("data").eq("user_id", user.id).maybeSingle();
      const v = data?.data?.signal_engine === "classic" ? "classic" : "primary";
      if (alive) { setEngine(v); try { localStorage.setItem(KEY, v); } catch { /* ignore */ } }
    })().catch(() => {});
    return () => { alive = false; };
  }, []);
  const save = useCallback(async (v) => {
    const next = v === "classic" ? "classic" : "primary";
    setEngine(next); try { localStorage.setItem(KEY, next); } catch { /* ignore */ }
    const { data: { user } } = await supabase.auth.getUser();
    const { data } = await supabase.from("edge_settings").select("data").eq("user_id", user.id).maybeSingle();
    const { error } = await supabase.from("edge_settings").upsert({ user_id: user.id, data: { ...(data?.data || {}), signal_engine: next }, updated_at: new Date().toISOString() });
    if (error) throw new Error(error.message);
  }, []);
  return [engine, save];
}
