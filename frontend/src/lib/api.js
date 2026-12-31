import { supabase } from "./supabaseClient";
import { fetchRetry } from "./net";

const BASE_URL = import.meta.env.VITE_API_URL || "http://localhost:8787";

async function authedFetch(path, options = {}, net = {}) {
  const {
    data: { session },
  } = await supabase.auth.getSession();

  const token = session?.access_token;
  const res = await fetchRetry(`${BASE_URL}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  }, net);

  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

export const api = {
  runChecklist: (payload) =>
    authedFetch("/api/checklist", { method: "POST", body: JSON.stringify(payload) }),
  analyzeTrades: (limit = 20) =>
    authedFetch("/api/coach/analyze", { method: "POST", body: JSON.stringify({ limit }) }),
  coachHistory: () => authedFetch("/api/coach/history"),
  analyticsSummary: () => authedFetch("/api/analytics/summary"),
  aiStatus: () => authedFetch("/api/ai/status"),
  aiAnalyses: (pair) => authedFetch(`/api/ai/analyses${pair ? `?pair=${encodeURIComponent(pair)}` : ""}`),
  // an AI analysis legitimately takes 15-60 s (free-tier spacing + model time): long limit, no automatic re-send (a re-send would run it twice), no "server asleep" banner
  aiAnalyze: (pair) => authedFetch("/api/ai/analyze", { method: "POST", body: JSON.stringify({ pair }) }, { timeoutMs: 150000, retries: 0, banner: false }),
  aiLatest: () => authedFetch("/api/ai/latest"),
  backtest: (pair, step, minGrade, costAtr, entryFrac, profile, engine) => authedFetch("/api/scanner/backtest", { method: "POST", body: JSON.stringify({ pair, step, minGrade, costAtr, entryFrac, profile, engine }) }),
  aiOverview: (pairs) => authedFetch("/api/ai/overview", { method: "POST", body: JSON.stringify({ pairs }) }),
  health: () => authedFetch("/api/system/health"),
  telegramTest: () => authedFetch("/api/system/telegram-test", { method: "POST" }),
  signalStats: () => authedFetch("/api/scanner/stats"),
  runScan: () => authedFetch("/api/scanner/run", { method: "POST" }),
  listSignals: (grade) => authedFetch(`/api/scanner/signals${grade ? `?grade=${grade}` : ""}`),
  updateSignalStatus: (id, status) =>
    authedFetch(`/api/scanner/signals/${id}`, { method: "PATCH", body: JSON.stringify({ status }) }),
};
