// Discipline mark: a shield holding three rising candles. Gold to teal gradient.
export function LogoMark({ size = 36 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-label="Discipline">
      <defs>
        <linearGradient id="lg-shield" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#f5b842" /><stop offset="1" stopColor="#2dd4bf" /></linearGradient>
        <linearGradient id="lg-bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#13203f" /><stop offset="1" stopColor="#0a1226" /></linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill="url(#lg-bg)" />
      <path d="M32 8 12 16v14c0 12 8 21 20 26 12-5 20-14 20-26V16z" fill="none" stroke="url(#lg-shield)" strokeWidth="4" strokeLinejoin="round" />
      <rect x="22" y="30" width="5" height="12" rx="1.5" fill="#2dd4bf" />
      <rect x="30" y="24" width="5" height="18" rx="1.5" fill="#f5b842" />
      <rect x="38" y="19" width="5" height="23" rx="1.5" fill="#34d399" />
    </svg>
  );
}

export default function Logo({ size = 36, sub = true }) {
  return (
    <div className="flex items-center gap-3">
      <LogoMark size={size} />
      <div className="leading-tight">
        <p className="text-lg font-extrabold tracking-tight brand-text">Discipline</p>
        {sub && <p className="text-[11px] text-muted">Trade the plan</p>}
      </div>
    </div>
  );
}
