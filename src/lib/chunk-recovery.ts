/**
 * Stale-deploy recovery.
 *
 * After a panel update the browser may still hold the previous index.html,
 * which points at hashed chunk files (e.g. `_authed.accounts_._id-CFy7FBkj.js`)
 * that no longer exist on the server. The dynamic import then fails with
 * "Failed to fetch dynamically imported module" (often surfaced as 502/404)
 * and the route renders an error boundary forever.
 *
 * Fix: detect that specific class of error and hard-recover by purging any
 * service worker + cache storage and reloading the document with a
 * cache-busting query param. Guarded so we never loop more than twice.
 */

const FLAG = "grvpn:chunk-reload";
const MAX_ATTEMPTS = 3;

/** Hashed route chunk referenced by an outdated index.html is gone. */
const CHUNK_RE =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk \d+ failed|Loading CSS chunk/i;

/** Same root cause, different symptom: the client bundle and the server's
 *  route tree disagree, so the router resolves a match whose route (or route
 *  options) does not exist in this bundle and crashes while rendering it —
 *  "Cannot read properties of undefined (reading 'component')". This is never
 *  an application bug we can fix at runtime; the only cure is loading the
 *  build the server is actually serving. */
const ROUTE_TREE_RE =
  /reading '(component|options|parentRoute|_nonReactive)'|of undefined \(reading 'component'\)|routesById|Invariant failed/i;

export function isStaleChunkError(error: unknown): boolean {
  const msg = String((error as { message?: string } | null)?.message ?? error ?? "");
  if (!msg) return false;
  return CHUNK_RE.test(msg) || ROUTE_TREE_RE.test(msg);
}

function attempts(): number {
  try {
    return Number(sessionStorage.getItem(FLAG) || "0") || 0;
  } catch {
    return MAX_ATTEMPTS;
  }
}

/** Call once the app has rendered successfully so a later deploy can recover again. */
export function clearChunkRecoveryFlag(): void {
  try {
    sessionStorage.removeItem(FLAG);
  } catch {
    /* ignore */
  }
}

/** True once automatic recovery has used up its attempts. The caller must then
 *  stop promising an automatic reload (which will never come) and offer the
 *  user a manual one instead — otherwise the page is stuck forever on a
 *  "Reloading…" message that lies. */
export function recoveryExhausted(): boolean {
  return attempts() >= MAX_ATTEMPTS;
}

/** Purge any service worker + cache storage and reload the document with a
 *  cache-busting query param, so a proxy/browser can't keep serving the stale
 *  index.html. Never blocks the reload on cleanup for more than ~1.2s. */
function purgeCachesAndReload(): void {
  const finish = () => {
    const url = new URL(window.location.href);
    url.searchParams.set("_v", Date.now().toString(36));
    window.location.replace(url.toString());
  };

  const jobs: Promise<unknown>[] = [];
  try {
    // Force the browser's own HTTP cache to re-fetch the document, otherwise a
    // cached index.html can keep pointing at the missing chunks even after the
    // reload and recovery appears to "not work".
    jobs.push(
      fetch(window.location.href, { cache: "reload", credentials: "same-origin" }).catch(
        () => null,
      ),
    );
  } catch {
    /* ignore */
  }
  try {
    if ("serviceWorker" in navigator) {
      jobs.push(
        navigator.serviceWorker
          .getRegistrations()
          .then((regs) => Promise.all(regs.map((r) => r.unregister().catch(() => null))))
          .catch(() => null),
      );
    }
    if (typeof caches !== "undefined") {
      jobs.push(
        caches
          .keys()
          .then((keys) => Promise.all(keys.map((k) => caches.delete(k).catch(() => null))))
          .catch(() => null),
      );
    }
  } catch {
    /* ignore */
  }

  // Never block the reload on cleanup.
  const timeout = new Promise((res) => window.setTimeout(res, 1200));
  Promise.race([Promise.all(jobs), timeout]).then(finish, finish);
}

/** Returns true when a recovery reload was started, false when the attempt cap
 *  is already spent (so the caller can surface a manual escape hatch). */
export function recoverFromStaleChunk(error?: unknown): boolean {
  if (typeof window === "undefined") return false;
  if (error !== undefined && !isStaleChunkError(error)) return false;

  const n = attempts();
  if (n >= MAX_ATTEMPTS) return false;
  try {
    sessionStorage.setItem(FLAG, String(n + 1));
  } catch {
    /* ignore */
  }

  purgeCachesAndReload();
  return true;
}

/** User-initiated hard reload. Unlike automatic recovery this bypasses the
 *  attempt cap — a person clicking "Reload" always deserves a fresh fetch — and
 *  resets the counter so the freshly loaded build starts from a clean slate. */
export function forceReload(): void {
  if (typeof window === "undefined") return;
  clearChunkRecoveryFlag();
  purgeCachesAndReload();
}

/** Catch chunk failures that happen outside a React error boundary. */
export function installChunkRecoveryListeners(): () => void {
  if (typeof window === "undefined") return () => {};
  // Vite dispatches this event before a rejected route import reaches the
  // router/React error boundaries. In some browsers the rejection is then
  // consumed internally, so listening only for `error` and
  // `unhandledrejection` leaves the page blank.
  const onPreloadError = (event: Event) => {
    const payload = event as Event & { payload?: unknown };
    // Swallow the failure ONLY when a reload is actually on its way. Once the
    // automatic attempts are spent, preventDefault() hid the error from the
    // router: the route import never settled, no error page rendered, and the
    // panel sat on the grey loading skeleton forever (URL ending in `?_v=…`).
    // Letting it through shows the route error page with a manual Reload.
    if (recoverFromStaleChunk(payload.payload)) event.preventDefault();
  };
  const onRejection = (e: PromiseRejectionEvent) => {
    if (isStaleChunkError(e.reason)) recoverFromStaleChunk(e.reason);
  };
  const onError = (e: ErrorEvent) => {
    if (isStaleChunkError(e.error ?? e.message)) recoverFromStaleChunk(e.error ?? e.message);
  };
  window.addEventListener("vite:preloadError", onPreloadError);
  window.addEventListener("unhandledrejection", onRejection);
  window.addEventListener("error", onError);
  return () => {
    window.removeEventListener("vite:preloadError", onPreloadError);
    window.removeEventListener("unhandledrejection", onRejection);
    window.removeEventListener("error", onError);
  };
}
