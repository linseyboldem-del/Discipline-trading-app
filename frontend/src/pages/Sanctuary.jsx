import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { HeartPulse, CheckCircle2, Circle } from "lucide-react";

const PHASES = [["Breathe in", 4], ["Hold", 4], ["Breathe out", 6], ["Hold", 2]];
const GROUND = [
  "Name 5 things you can see right now",
  "Feel 4 things you can touch (feet on the floor, the chair, your hands)",
  "Stand up, walk away from the screen, drink water",
  "Say it aloud: one trade does not define my month",
];
const PROMPTS = [
  "What exactly happened, in one sentence, without judging myself?",
  "Did I follow my plan on that trade? Yes or no.",
  "What am I feeling right now, and where in my body?",
  "If a friend had taken this trade, what would I tell them?",
  "What is the next correct action, even if that action is to do nothing?",
];

export default function Sanctuary() {
  const [running, setRunning] = useState(false);
  const [phase, setPhase] = useState(0);
  const [left, setLeft] = useState(PHASES[0][1]);
  const [rounds, setRounds] = useState(0);
  const [checks, setChecks] = useState(GROUND.map(() => false));
  const [secs, setSecs] = useState(0);
  const [timerOn, setTimerOn] = useState(false);
  const [notes, setNotes] = useState(PROMPTS.map(() => ""));
  const ref = useRef();

  useEffect(() => {
    if (!running) return;
    ref.current = setInterval(() => {
      setLeft((l) => {
        if (l > 1) return l - 1;
        setPhase((p) => { const n = (p + 1) % PHASES.length; if (n === 0) setRounds((r) => r + 1); setLeft(PHASES[n][1]); return n; });
        return 1;
      });
    }, 1000);
    return () => clearInterval(ref.current);
  }, [running]);
  useEffect(() => {
    if (!timerOn) return;
    const t = setInterval(() => setSecs((s) => s + 1), 1000); return () => clearInterval(t);
  }, [timerOn]);

  const big = phase === 0 ? 1.25 : phase === 2 ? 0.8 : phase === 1 ? 1.25 : 0.8;
  const mm = String(Math.floor(secs / 60)).padStart(2, "0"), ss = String(secs % 60).padStart(2, "0");
  const target = 15 * 60;

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h2 className="text-xl font-semibold flex items-center gap-2"><HeartPulse size={20} className="text-gold" /> Sanctuary</h2>
        <p className="text-sm text-muted">Use this after a loss, before revenge, or any time your heart is racing. Nothing here is saved, it is just for you.</p>
      </div>

      <div className="card flex flex-col items-center gap-4 py-8">
        <div className="w-40 h-40 rounded-full border-2 border-gold flex items-center justify-center transition-transform ease-linear" style={{ transform: `scale(${running ? big : 1})`, transitionDuration: `${running ? PHASES[phase][1] : 0.4}s`, background: "rgba(212,175,55,0.08)" }}>
          <div className="text-center"><p className="text-lg font-medium">{running ? PHASES[phase][0] : "Ready"}</p>{running && <p className="text-2xl text-gold">{left}</p>}</div>
        </div>
        <p className="text-xs text-muted">Box breathing: 4 in, 4 hold, 6 out, 2 hold. {rounds > 0 && `Rounds done: ${rounds}`}</p>
        <button className="btn-primary" onClick={() => { setRunning((r) => !r); if (!running) { setPhase(0); setLeft(PHASES[0][1]); } }}>{running ? "Stop" : "Start breathing"}</button>
      </div>

      <div className="card space-y-2">
        <h3 className="font-medium">Ground yourself</h3>
        {GROUND.map((t, i) => (
          <button key={i} onClick={() => setChecks(checks.map((v, j) => (j === i ? !v : v)))} className="flex items-center gap-2 text-sm text-left w-full py-1">
            {checks[i] ? <CheckCircle2 size={18} className="text-good shrink-0" /> : <Circle size={18} className="text-muted shrink-0" />}<span className={checks[i] ? "line-through text-muted" : ""}>{t}</span>
          </button>
        ))}
      </div>

      <div className="card space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-medium">Cool-down timer</h3>
          <span className={`text-2xl font-mono ${secs >= target ? "text-good" : ""}`}>{mm}:{ss}</span>
        </div>
        <p className="text-xs text-muted">15 minutes away from the charts after a loss. {secs >= target ? "Done. You may return when you are calm." : ""}</p>
        <div className="flex gap-2"><button className="btn-secondary" onClick={() => setTimerOn((t) => !t)}>{timerOn ? "Pause" : "Start"}</button><button className="btn-secondary" onClick={() => { setTimerOn(false); setSecs(0); }}>Reset</button></div>
      </div>

      <div className="card space-y-3">
        <h3 className="font-medium">Reflect</h3>
        {PROMPTS.map((p, i) => (<div key={i}><label className="label !normal-case !text-sm">{p}</label><input className="input" value={notes[i]} onChange={(e) => setNotes(notes.map((v, j) => (j === i ? e.target.value : v)))} /></div>))}
        <p className="text-xs text-muted">Want to keep a lesson? Put it in the <Link to="/notebook" className="text-gold underline">Notebook</Link> or the <Link to="/journal" className="text-gold underline">Journal</Link>.</p>
      </div>
    </div>
  );
}
