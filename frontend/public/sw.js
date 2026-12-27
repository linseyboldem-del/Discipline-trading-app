// Minimal service worker: lets the app be installed on a phone. It never caches API calls or app code,
// so you always get the live version.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
