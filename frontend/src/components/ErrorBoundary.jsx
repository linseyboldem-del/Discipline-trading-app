import { Component } from "react";

// A crash while drawing a page used to leave a blank screen. Now it says what happened and offers a one-click reset
// of the saved chart/layout settings (the usual cause after an update). Your sign-in and data are not touched.
export default class ErrorBoundary extends Component {
  state = { err: null };
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err, info) { console.error("App crashed:", err, info?.componentStack); }
  reset = () => {
    try { Object.keys(localStorage).filter((k) => k.startsWith("term_") || k.startsWith("discipline-")).forEach((k) => localStorage.removeItem(k)); } catch { /* ignore */ }
    location.href = "/";
  };
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="card max-w-lg space-y-3">
          <h2 className="text-lg font-semibold">This page hit a problem</h2>
          <p className="text-sm text-muted">Nothing was lost. This usually happens after an update when old saved chart settings no longer fit. Try reloading; if it happens again, reset the saved layout.</p>
          <pre className="text-xs text-bad whitespace-pre-wrap break-words">{String(this.state.err?.message || this.state.err).slice(0, 300)}</pre>
          <div className="flex gap-2"><button className="btn-primary" onClick={() => location.reload()}>Reload</button><button className="btn-secondary" onClick={this.reset}>Reset saved layout and reload</button></div>
        </div>
      </div>
    );
  }
}
