// If the app has drawn nothing 15 seconds after the page opened, say so instead of leaving a blank screen.
(function () {
  var errs = [];
  window.addEventListener("error", function (e) { errs.push(String(e.message || e)); });
  window.addEventListener("unhandledrejection", function (e) { errs.push(String(e.reason && e.reason.message || e.reason)); });
  setTimeout(function () {
    var r = document.getElementById("root");
    if (r && r.children.length === 0) {
      r.innerHTML = '<div style="font-family:system-ui;color:#cbd5e1;padding:32px;max-width:560px;margin:10vh auto;line-height:1.5"><h2 style="color:#f5b842">The app did not start</h2><p>Try a hard refresh (Ctrl+Shift+R). If it stays blank, open this site in a private window; if that works, clear the data for this site (padlock icon > Site settings > Clear data).</p><p style="font-size:12px;color:#94a3b8">' + (errs[0] || "No error was reported; a script may have been blocked.").replace(/</g, "&lt;") + "</p></div>";
    }
  }, 15000);
})();
