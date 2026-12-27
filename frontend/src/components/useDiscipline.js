import { useCallback, useEffect, useState } from "react";
import { terminalApi } from "../lib/terminalApi";

// One shared poll for the sidebar meter and the Dashboard card (30s). Quietly returns null if the backend is asleep.
let cache = null, at = 0, inflight = null;
async function fetchOnce(force) {
  if (!force && cache && Date.now() - at < 15000) return cache;
  if (inflight) return inflight;
  inflight = terminalApi.discipline().then((d) => { cache = d; at = Date.now(); return d; }).catch(() => cache).finally(() => { inflight = null; });
  return inflight;
}

export function useDiscipline() {
  const [data, setData] = useState(cache);
  const reload = useCallback(() => fetchOnce(true).then((d) => d && setData(d)), []);
  useEffect(() => {
    let alive = true;
    fetchOnce(false).then((d) => alive && d && setData(d));
    const t = setInterval(() => fetchOnce(true).then((d) => alive && d && setData(d)), 30000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  return { data, reload };
}
