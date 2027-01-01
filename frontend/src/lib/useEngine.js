import { useEffect, useState, useCallback } from "react";
import { supabase } from "./supabaseClient";

// Five signal engines run side by side. "primary" is the redesigned engine and the default; "silverbullet" is the ICT Silver Bullet (time-boxed FVG entries); "crt" is candle range theory on H4; "msnr" fades fresh / flipped Malaysian support and resistance levels; "classic" is the previous logic frozen as a yardstick.
// "asian" and "trendob" were retired after the all-pairs backtest: they no longer run, but old signals stored under them still map to a label.
// The ACTIVE engine decides whose signals send alerts, get the AI second opinion and show on the Terminal chart. All are always stored and comparable.
const KEY = "signal_engine";
export const MODEL_ENGINE = { silver_bullet: "silverbullet", crt_range: "crt", msnr_level: "msnr", asian_sweep: "asian", trend_ob: "trendob" };
export const engineOf = (s) => (typeof s?.model === "string" && s.model.startsWith("classic_") ? "classic" : MODEL_ENGINE[s?.model] || "primary");
export const ENGINES = ["primary", "silverbullet", "crt", "msnr", "classic"];
export const ENGINE_LABEL = { primary: "Primary", silverbullet: "Silver Bullet", crt: "CRT (H4 range)", msnr: "MSNR (levels)", classic: "Classic (previous)", asian: "Asian sweep (retired)", trendob: "Trend OB (retired)" };
const pick = (v) => (ENGINES.includes(v) ? v : "primary");

export function useActiveEngine() {
  const [engine, setEngine] = useState(() => { try { return pick(localStorage.getItem(KEY)); } catch { return "primary"; } });
  useEffect(() => {
    let alive = true;
    (async () => {
      const { data: { user } } = await supabase.auth.getUser(); if (!user) return;
      const { data } = await supabase.from("edge_settings").select("data").eq("user_id", user.id).maybeSingle();
      const v = pick(data?.data?.signal_engine);
      if (alive) { setEngine(v); try { localStorage.setItem(KEY, v); } catch { /* ignore */ } }
    })().catch(() => {});
    return () => { alive = false; };
  }, []);
  const save = useCallback(async (v) => {
    const next = pick(v);
    setEngine(next); try { localStorage.setItem(KEY, next); } catch { /* ignore */ }
    const { data: { user } } = await supabase.auth.getUser();
    const { data } = await supabase.from("edge_settings").select("data").eq("user_id", user.id).maybeSingle();
    const { error } = await supabase.from("edge_settings").upsert({ user_id: user.id, data: { ...(data?.data || {}), signal_engine: next }, updated_at: new Date().toISOString() });
    if (error) throw new Error(error.message);
  }, []);
  return [engine, save];
}
