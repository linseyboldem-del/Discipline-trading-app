// Wires the Terminal into your existing files WITHOUT replacing them.
// Run from the repo root (the folder that contains backend/ and frontend/):
//     node tools/apply_terminal.js
// Safe to run twice. Each file is backed up as <file>.bak-terminal first.
const fs = require("fs");
const path = require("path");

const root = process.cwd();
const results = [];
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
function write(p, text) {
  const full = path.join(root, p);
  if (!fs.existsSync(full + ".bak-terminal")) fs.copyFileSync(full, full + ".bak-terminal");
  fs.writeFileSync(full, text);
}
function step(file, name, fn) {
  try {
    if (!fs.existsSync(path.join(root, file))) { results.push([false, file, `not found (are you in the repo root?)`]); return; }
    const out = fn(read(file));
    if (out === null) results.push([true, file, `${name}: already done`]);
    else { write(file, out); results.push([true, file, `${name}: patched`]); }
  } catch (e) { results.push([false, file, `${name}: ${e.message}`]); }
}
const lines = (s) => s.split(/\r?\n/);
const eol = (s) => (s.includes("\r\n") ? "\r\n" : "\n");

// 1) backend/server.js
step("backend/server.js", "mount terminal routes", (src) => {
  if (src.includes("mountTerminal")) return null;
  if (!/requireAuth/.test(src) || !/requireScannerKey/.test(src)) throw new Error("expected requireAuth and requireScannerKey in server.js");
  const L = lines(src), nl = eol(src);
  let lastReq = -1;
  L.forEach((l, i) => { if (/^\s*const .*require\(/.test(l)) lastReq = i; });
  if (lastReq < 0) throw new Error("could not find the require(...) block");
  L.splice(lastReq + 1, 0, 'const { mountTerminal } = require("./routes/terminal");');
  let at = L.findIndex((l) => /^\s*const PORT\b/.test(l));
  if (at < 0) at = L.findIndex((l) => /app\.listen\(/.test(l));
  if (at < 0) throw new Error("could not find where the server starts (const PORT / app.listen)");
  L.splice(at, 0, "// Terminal: live charts + paper trading", "mountTerminal(app, { requireAuth, requireScannerKey });", "");
  return L.join(nl);
});

// 2) frontend/src/App.jsx
step("frontend/src/App.jsx", "add /terminal route", (src) => {
  if (src.includes("pages/Terminal")) return null;
  const L = lines(src), nl = eol(src);
  let lastImp = -1;
  L.forEach((l, i) => { if (/^import .* from /.test(l)) lastImp = i; });
  if (lastImp < 0) throw new Error("could not find the import block");
  L.splice(lastImp + 1, 0, 'import Terminal from "./pages/Terminal";');
  let at = L.findIndex((l) => /<Route\s+path="\*"/.test(l));
  if (at < 0) at = L.findIndex((l) => /<\/Routes>/.test(l));
  if (at < 0) throw new Error("could not find <Routes> block");
  const indent = L[at].match(/^\s*/)[0];
  L.splice(at, 0, `${indent}<Route path="/terminal" element={<Terminal />} />`);
  return L.join(nl);
});

// 3) frontend/src/components/Nav.jsx
step("frontend/src/components/Nav.jsx", "add Terminal link", (src) => {
  if (src.includes('"/terminal"')) return null;
  const L = lines(src), nl = eol(src);
  const at = L.findIndex((l) => /to:\s*"\/signals"/.test(l));
  if (at < 0) throw new Error('could not find the { to: "/signals" ... } entry');
  const icon = (L[at].match(/icon:\s*([A-Za-z0-9_]+)/) || [])[1];
  if (!icon) throw new Error("could not read the icon name");
  const indent = L[at].match(/^\s*/)[0];
  L.splice(at, 0, `${indent}{ to: "/terminal", label: "Terminal", icon: ${icon} },`);
  return L.join(nl);
});

// 4) frontend/package.json: chart library dependency
step("frontend/package.json", "add lightweight-charts", (src) => {
  const pkg = JSON.parse(src);
  if (pkg.dependencies && pkg.dependencies["lightweight-charts"]) return null;
  pkg.dependencies = { ...(pkg.dependencies || {}), "lightweight-charts": "^4.2.3" };
  return JSON.stringify(pkg, null, 2) + eol(src);
});

// 5) allow bigger JSON bodies (default 100 KB is tight for candle batches)
step("backend/server.js", "raise JSON body limit", (src) => {
  if (!/express\.json\(\s*\)/.test(src)) return null; // already customised
  return src.replace(/express\.json\(\s*\)/, 'express.json({ limit: "5mb" })');
});

console.log("");
let bad = 0;
for (const [ok, file, msg] of results) { console.log(`${ok ? "  OK " : " FAIL"}  ${file}  -  ${msg}`); if (!ok) bad++; }
console.log(bad ? `\n${bad} step(s) failed. Nothing else was changed. Tell me which line failed.\n` : "\nAll wired. Next: cd frontend ; npm install   (this updates package-lock.json) - then commit and push.\n");
process.exit(bad ? 1 : 0);
