// GRVPN Vortexa service worker — disabled.
// Older versions cached the HTML shell which caused CSS to break after
// a new deploy (the cached HTML referenced hashed asset URLs that no
// longer existed). This version unregisters itself and purges caches.
self.addEventListener("install", (e) => { self.skipWaiting(); });
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
      await self.registration.unregister();
      const clients = await self.clients.matchAll({ type: "window" });
      for (const c of clients) { try { c.navigate(c.url); } catch {} }
    } catch {}
  })());
});
self.addEventListener("fetch", () => { /* passthrough */ });
