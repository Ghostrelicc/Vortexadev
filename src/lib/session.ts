import { api, errorStatus } from "@/lib/api";

// The session check used to hit /auth/me on EVERY navigation into the authed
// subtree, so each page change paid a full network round-trip before the route
// could even start rendering. The answer changes only on login/logout, so it is
// cached in memory for a short window.
const SESSION_TTL_MS = 60_000;
// A navigation must never hang on this check. `/auth/me` has no timeout of its
// own, so when the backend is momentarily saturated the route's beforeLoad
// never resolves and the page sits on the global PageSkeleton forever (the
// "account page stuck loading" report). Past this budget we answer with the
// last known state and let the revalidation finish in the background.
const SESSION_WAIT_MS = 4_000;
let sessionAt = 0;
let sessionOk = false;
let sessionInFlight: Promise<boolean> | null = null;
const AUTHED_FLAG = "grvpn.authed.v1";

/** Sticky "this browser has signed in before" marker, so a slow /auth/me on a
 *  hard reload lets the admin through instead of bouncing them to /login. */
function everAuthed(): boolean {
  try { return localStorage.getItem(AUTHED_FLAG) === "1"; } catch { return false; }
}
function setEverAuthed(v: boolean) {
  try { v ? localStorage.setItem(AUTHED_FLAG, "1") : localStorage.removeItem(AUTHED_FLAG); } catch { /* ignore */ }
}

/** Must be called on sign-out (and sign-in), otherwise the cached "yes" keeps
 *  the authed subtree reachable for up to a minute after the session is gone —
 *  which reads as "the logout button does nothing". */
export function clearSessionCache() {
  sessionOk = false;
  sessionAt = 0;
  sessionInFlight = null;
  setEverAuthed(false);
}

/** Prime the cache right after a successful /auth/login so the very next route
 *  guard does not need a network round-trip to let the admin in. Without this
 *  the redirect after sign-in races a fresh /auth/me and a single slow or
 *  failed call bounces the admin straight back to /login. */
export function markSignedIn() {
  sessionOk = true;
  sessionAt = Date.now();
  sessionInFlight = null;
  setEverAuthed(true);
}

export async function hasSession(): Promise<boolean> {
  // Documented local preview: `vite dev` (scripts/dev-preview.mjs sets
  // GRVPN_ALLOW_INSECURE_DEV=1) serves the panel WITHOUT the production
  // web-server, so the /auth/* endpoints don't exist and /auth/me 404s. Treat
  // the session as present so authed pages are reachable, exactly as the dev
  // launcher promises. `import.meta.env.DEV` is a compile-time constant that is
  // `false` in every `vite build` output — the branch is dead-code-eliminated
  // in the bundle the VPS serves, so production auth stays fail-closed.
  if (import.meta.env.DEV) return true;
  if (sessionOk && Date.now() - sessionAt < SESSION_TTL_MS) return true;
  if (!sessionInFlight) {
    sessionInFlight = api.auth
    .me()
    .then((me) => {
      sessionOk = Boolean(me);
      sessionAt = Date.now();
      setEverAuthed(sessionOk);
      return sessionOk;
    })
    .catch((e) => {
      // Only the server explicitly saying "no" means signed out. A timeout,
      // an offline moment, or a 5xx from a restarting/saturated backend used
      // to be read as a logout, which is exactly the "log in, wait a second,
      // refresh, and the panel says I'm not logged in" report. On those we
      // keep the previous verdict and let the next check settle it.
      const status = errorStatus(e);
      if (status === 401 || status === 403) {
        sessionOk = false;
        sessionAt = Date.now();
        setEverAuthed(false);
        return false;
      }
      sessionOk = false;
      sessionAt = 0;
      return everAuthed();
    })
    .finally(() => {
      sessionInFlight = null;
    });
  }
  const pending = sessionInFlight;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bail = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(everAuthed()), SESSION_WAIT_MS);
  });
  try {
    return await Promise.race([pending, bail]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
