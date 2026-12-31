// fetch with a time limit and one automatic retry. The free Render backend goes to sleep and takes 30 to 60 seconds to wake;
// without this the page just sits empty and never says why.
let slowCount = 0; const listeners = new Set();
const emit = () => listeners.forEach((f) => f(slowCount > 0));
export const onBackendSlow = (f) => { listeners.add(f); return () => listeners.delete(f); };

export async function fetchRetry(url, options = {}, { timeoutMs = 45000, retries = 1, banner = true } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeoutMs);
    let fired = false; const slow = banner ? setTimeout(() => { fired = true; slowCount++; emit(); }, 4000) : null;
    const finish = () => { clearTimeout(t); clearTimeout(slow); if (fired) { fired = false; slowCount = Math.max(0, slowCount - 1); emit(); } };
    try {
      const res = await fetch(url, { ...options, signal: ctl.signal });
      finish();
      if ([502, 503, 504].includes(res.status) && attempt < retries) { await new Promise((r) => setTimeout(r, 3000)); continue; }   // Render still waking up
      return res;
    } catch (e) {
      finish(); lastErr = e;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error(lastErr?.name === "AbortError" ? "The backend did not answer in time. It may be waking up (free hosting sleeps). Wait a minute and refresh." : "Cannot reach the backend. Check your internet connection, then refresh.");
}
