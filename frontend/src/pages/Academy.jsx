import { useState } from "react";
import { GraduationCap, ChevronDown } from "lucide-react";

const LESSONS = [
  { group: "Strategy", items: [
    { t: "The Unicorn model in 6 steps", b: ["1. Higher timeframe bias: where is price likely to go (Daily / H4 liquidity and imbalances)?", "2. Wait for a liquidity sweep of an obvious high or low during London or New York.", "3. Look for a displacement candle that breaks structure after the sweep.", "4. Mark the Fair Value Gap and the Breaker block it leaves. Where they overlap is the Unicorn zone.", "5. Enter on the retrace into the overlap. Stop beyond the sweep. Target the opposite liquidity, at least 2R.", "6. No overlap, no trade."] },
    { t: "Kill zones: when to trade", b: ["Liquidity is thinnest and moves are cleanest in short windows: London open and New York open.", "In Nairobi time these are roughly 10:00 to 13:00 and 15:00 to 18:00. Check your Guardrails windows match.", "Outside them, you are guessing. Close the platform."] },
    { t: "Reading a good A-grade setup", b: ["Bias agrees with the trade direction.", "A clear sweep happened before entry.", "Entry zone has two or more confluences (FVG, order block, breaker, OTE 62 to 79 percent retrace).", "Stop is logical, not hopeful. Reward is at least 2R.", "No high-impact news inside your block window."] },
  ] },
  { group: "Risk", items: [
    { t: "Position sizing from the stop", b: ["Risk amount = balance x risk percent. Lots = risk amount / (stop distance in ticks x tick value).", "The Terminal does this for you. Never size by feel.", "1 percent per trade means ten losses in a row cost about 10 percent. That is survivable. 5 percent per trade is not."] },
    { t: "Why R multiples beat dollars", b: ["R is your risk on the trade. A 2R win pays two times what you risked.", "At 2R targets you only need to win 34 percent of trades to break even, before costs.", "Track R, not money. It removes account size from your emotions."] },
  ] },
  { group: "Psychology", items: [
    { t: "Revenge trading and how to stop it", b: ["Signs: a trade soon after a loss, larger size, no checklist, a feeling of owing the market.", "The guardrail is the cure: a stop after consecutive losses, a cooldown, then the Sanctuary.", "Make the rule when calm. Obey it when not."] },
    { t: "FOMO and chasing", b: ["If price already moved without you, the trade is gone. Another comes.", "A missed trade costs nothing. A chased trade costs 1R.", "Write the pair and the missed move in your Journal; review it weekly."] },
    { t: "Journaling that actually helps", b: ["Log emotion before and after, and whether you followed the plan. Those two fields feed your Reports.", "Review the Reports page every Sunday. Choose one thing to change next week, only one."] },
  ] },
];

export default function Academy() {
  const [open, setOpen] = useState("The Unicorn model in 6 steps");
  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h2 className="text-xl font-semibold flex items-center gap-2"><GraduationCap size={20} className="text-gold" /> Academy</h2>
        <p className="text-sm text-muted">Short lessons that match how this system works. Educational, not financial advice.</p>
      </div>
      {LESSONS.map((g) => (
        <div key={g.group} className="space-y-2">
          <p className="text-xs uppercase tracking-wider text-muted">{g.group}</p>
          {g.items.map((l) => (
            <div key={l.t} className="card !p-0 overflow-hidden">
              <button className="w-full flex items-center justify-between p-4 text-left font-medium" onClick={() => setOpen(open === l.t ? null : l.t)}>{l.t}<ChevronDown size={16} className={`transition-transform ${open === l.t ? "rotate-180" : ""}`} /></button>
              {open === l.t && <ul className="px-4 pb-4 space-y-2 text-sm text-body">{l.b.map((x, i) => <li key={i}>{x}</li>)}</ul>}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
