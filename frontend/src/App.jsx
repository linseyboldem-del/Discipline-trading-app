import { Routes, Route, Navigate } from "react-router-dom";
import { useEffect, useState } from "react";
import { useAuth } from "./lib/AuthContext";
import { onBackendSlow } from "./lib/net";
import Nav from "./components/Nav";
import Login from "./pages/Login";
import Dashboard from "./pages/Dashboard";
import Signals from "./pages/Signals";
import AiAnalyst from "./pages/AiAnalyst";
import Backtest from "./pages/Backtest";
import Health from "./pages/Health";
import Checklist from "./pages/Checklist";
import Journal from "./pages/Journal";
import Coach from "./pages/Coach";
import Settings from "./pages/Settings";
import Terminal from "./pages/Terminal";
import Replay from "./pages/Replay";
import Today from "./pages/Today";
import News from "./pages/News";
import Notebook from "./pages/Notebook";
import Sanctuary from "./pages/Sanctuary";
import Reports from "./pages/Reports";
import Academy from "./pages/Academy";
import Guardrails from "./pages/Guardrails";
import Broker from "./pages/Broker";

export default function App() {
  const { session, loading } = useAuth();
  const [slow, setSlow] = useState(false);
  useEffect(() => onBackendSlow(setSlow), []);

  if (loading) {
    return <div className="min-h-screen flex items-center justify-center text-muted">Loading...</div>;
  }

  if (!session) {
    return <Login />;
  }

  return (
    <div className="flex">
      {slow && <div className="fixed top-0 left-0 right-0 z-50 text-center text-xs py-1 bg-gold text-black">Waking up the backend (the free server sleeps when idle). This can take up to a minute…</div>}
      <Nav />
      <main className="flex-1 min-w-0 px-4 pb-8 pt-16 md:p-8 max-w-7xl">
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/signals" element={<Signals />} />
          <Route path="/ai" element={<AiAnalyst />} />
          <Route path="/backtest" element={<Backtest />} />
          <Route path="/health" element={<Health />} />
          <Route path="/checklist" element={<Checklist />} />
          <Route path="/journal" element={<Journal />} />
          <Route path="/coach" element={<Coach />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/terminal" element={<Terminal />} />
          <Route path="/replay" element={<Replay />} />
          <Route path="/today" element={<Today />} />
          <Route path="/news" element={<News />} />
          <Route path="/notebook" element={<Notebook />} />
          <Route path="/sanctuary" element={<Sanctuary />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/academy" element={<Academy />} />
          <Route path="/guardrails" element={<Guardrails />} />
          <Route path="/broker" element={<Broker />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}
