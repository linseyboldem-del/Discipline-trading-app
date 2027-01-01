import { supabase } from "./supabaseClient";
import { fetchRetry } from "./net";

const BASE_URL = import.meta.env.VITE_API_URL || "http://localhost:8787";

async function call(path, options = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  const res = await fetchRetry(`${BASE_URL}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error || `Request failed (${res.status})`);
    err.reasons = body.reasons;
    err.status = res.status;
    throw err;
  }
  return body;
}

export const terminalApi = {
  bootstrap: () => call("/api/terminal/bootstrap"),
  instruments: () => call("/api/terminal/instruments"),
  quotes: (symbols = []) => call(`/api/terminal/quotes?symbols=${encodeURIComponent(symbols.join(","))}`),
  partial: (id, fraction = 0.5) => call(`/api/terminal/positions/${id}/partial`, { method: "POST", body: JSON.stringify({ fraction }) }),
  breakeven: (id) => call(`/api/terminal/positions/${id}/breakeven`, { method: "POST" }),
  candles: (pair, timeframe, limit = 300) =>
    call(`/api/terminal/candles?pair=${encodeURIComponent(pair)}&timeframe=${timeframe}&limit=${limit}`),
  account: () => call("/api/terminal/account"),
  positions: (status) => call(`/api/terminal/positions?status=${status}`),
  placeOrder: (payload) => call("/api/terminal/orders", { method: "POST", body: JSON.stringify(payload) }),
  modify: (id, patch) => call(`/api/terminal/positions/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  close: (id) => call(`/api/terminal/positions/${id}/close`, { method: "POST" }),
  closeAll: () => call("/api/terminal/positions/close-all", { method: "POST" }),
  cancel: (id) => call(`/api/terminal/orders/${id}`, { method: "DELETE" }),
  signals: () => call("/api/scanner/signals?limit=50"),
  discipline: () => call("/api/terminal/discipline"),
  alerts: () => call("/api/terminal/alerts"),
  addAlert: (a) => call("/api/terminal/alerts", { method: "POST", body: JSON.stringify(a) }),
  removeAlert: (id) => call(`/api/terminal/alerts/${id}`, { method: "DELETE" }),
};

export const brokerApi = {
  status: () => call("/api/broker/status"),
  add: (b) => call("/api/broker/accounts", { method: "POST", body: JSON.stringify(b) }),
  remove: (id) => call(`/api/broker/accounts/${id}`, { method: "DELETE" }),
  arm: (id, armed) => call(`/api/broker/accounts/${id}/arm`, { method: "POST", body: JSON.stringify({ armed }) }),
  unlockLive: (id, confirm) => call(`/api/broker/accounts/${id}/unlock-live`, { method: "POST", body: JSON.stringify({ confirm }) }),
  lockLive: (id) => call(`/api/broker/accounts/${id}/lock-live`, { method: "POST", body: "{}" }),
  failed: () => call("/api/terminal/positions?status=failed"),
};

// ---- edge extras (news, reports) ----
export const edgeApi = {
  news: (refresh) => call(`/api/edge/news${refresh ? "?refresh=1" : ""}`),
  newsPush: (raw) => call("/api/edge/news/push", { method: "POST", body: JSON.stringify({ raw }) }),
  report: (period) => call(`/api/edge/report?period=${period}`),
};
