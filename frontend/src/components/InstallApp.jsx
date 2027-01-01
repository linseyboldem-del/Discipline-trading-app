import { useEffect, useState } from "react";
import { Download } from "lucide-react";

// "Install as an app": opens Discipline in its own window (no browser tabs or address bar), with its own taskbar/dock icon.
// Chrome and Edge offer a real install prompt; when the browser does not, a short how-to is shown instead.
export default function InstallApp() {
  const [evt, setEvt] = useState(null);
  const [installed, setInstalled] = useState(() => window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true);
  const [help, setHelp] = useState(false);
  useEffect(() => {
    const on = (e) => { e.preventDefault(); setEvt(e); };
    const done = () => { setInstalled(true); setEvt(null); };
    window.addEventListener("beforeinstallprompt", on);
    window.addEventListener("appinstalled", done);
    return () => { window.removeEventListener("beforeinstallprompt", on); window.removeEventListener("appinstalled", done); };
  }, []);
  if (installed) return null;
  const click = async () => {
    if (evt) { evt.prompt(); try { await evt.userChoice; } catch { /* ignore */ } setEvt(null); }
    else setHelp((h) => !h);
  };
  return (
    <div className="mt-3">
      <button onClick={click} className="nav-link w-full border border-line" title="Open Discipline in its own window, like a desktop app">
        <span className="nav-icon bg-emerald-400/10 text-emerald-500"><Download size={15} /></span>Install app
      </button>
      {help && !evt && (
        <p className="text-xs text-muted mt-2 px-1">
          Chrome or Edge on a computer: open the browser menu (three dots) and choose <b>Install Discipline</b> (Chrome: "Cast, save and share" then "Install page as app"). iPhone: Share, then <b>Add to Home Screen</b>. Android: menu, then <b>Install app</b>.
        </p>
      )}
    </div>
  );
}
