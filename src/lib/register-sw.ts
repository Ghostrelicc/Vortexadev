/**
 * Service worker is disabled — it caused CSS to break on refresh after
 * new deploys because the cached HTML shell referenced stale hashed
 * asset URLs. We now proactively unregister any existing worker and
 * purge its caches on every load.
 */
export function registerServiceWorker(): void {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.getRegistrations?.().then((regs) => {
    regs.forEach((r) => { r.unregister().catch(() => null); });
  }).catch(() => null);
  if (typeof caches !== "undefined") {
    caches.keys?.().then((keys) => {
      keys.forEach((k) => { caches.delete(k).catch(() => null); });
    }).catch(() => null);
  }
}
