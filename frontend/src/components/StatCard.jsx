const TONES = {
  good: ["text-good", "from-good/70"], bad: ["text-bad", "from-bad/70"], warn: ["text-warn", "from-warn/70"], neutral: ["text-body", "from-accent/60"],
};
export default function StatCard({ label, value, sub, tone = "neutral" }) {
  const [text, bar] = TONES[tone] || TONES.neutral;
  return (
    <div className="card relative overflow-hidden">
      <span className={`absolute left-0 top-0 h-full w-1 bg-gradient-to-b ${bar} to-transparent`} />
      <p className="label">{label}</p>
      <p className={`text-2xl font-bold tracking-tight ${text}`}>{value}</p>
      {sub && <p className="text-xs text-muted mt-1">{sub}</p>}
    </div>
  );
}
