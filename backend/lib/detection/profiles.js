// Signal profiles: the same engine with different gates. "strict" is the original behaviour.
// Quality should come from the SCORE (grade A/B/C, shown on every signal), not from throwing setups away, so the
// balanced profile widens the windows a little and lets Daily-counter-trend reversals through when H4 agrees (capped at B).
// Use Backtest -> "Compare profiles on all pairs" on your own history to choose; do not trust this table alone.
const PROFILES = {
  strict:   { label: "Strict (original)", opts: {} },
  balanced: { label: "Balanced (more setups, same scoring)", opts: { counterTrend: "h4", reclaim: 5, mssMax: 16, sweepWin: 40, maxAway: 6, validBars: 40, pullback: true } },
  wide:     { label: "Wide (most setups, lowest bar)", opts: { counterTrend: "on", reclaim: 6, mssMax: 20, sweepWin: 48, maxAway: 7, validBars: 48, minRR: 1.5, minScore: 4, pullback: true, pbWin: 60, pbLeg: 1.5 } },
};
const profileOpts = (name) => ({ ...(PROFILES[name]?.opts || {}) });
module.exports = { PROFILES, profileOpts };
