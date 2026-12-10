// The panel document is served under https://<host>/dash/, but every API call
// in the app is written as an absolute "/api/..." path. nginx has no `/api`
// location at the root of that hostname, so those requests fell through to the
// catch-all `location /` → the SSH-over-WebSocket bridge, which answers 200 and
// then holds the connection open forever. That is why signing in produced "no
// response": POST /api/auth/login returned 200 with a body that never arrived.
//
// Fix: while the panel runs under a basepath, rewrite every same-origin
// "/api/..." request to "<basepath>/api/...", which nginx proxies to the panel
// server (it strips the prefix again). Patching fetch/EventSource/WebSocket
// once here keeps the ~60 call sites unchanged.

let installed = false;

/** "" at the root, "/dash" when the document is served under /dash.
 *  Only a known mount prefix counts — an ordinary first path segment such as
 *  "/login" or "/nodes" is a ROUTE, not a mount point, and prefixing API calls
 *  with it produced 500s like GET /login/api/panel/config. */
const MOUNTS = ["/dash"];

export function apiPrefix(): string {
  if (typeof window === "undefined") return "";
  const p = window.location.pathname;
  return MOUNTS.find((m) => p === m || p.startsWith(m + "/")) ?? "";
}

// Built-in server checks (domain DNS/TLS checks, status, fleet…) post to
// "/_serverFn/<id>". At the hostname root that also fell into the SSH bridge,
// which answers 200 with no content-type — the browser then reported
// "Invariant failed". Route them through the mount prefix like /api.
const PREFIXED = ["/api", "/_serverFn"];

export function rewrite(path: string, prefix: string): string {
  if (!prefix) return path;
  if (path.startsWith(prefix + "/")) return path;
  if (PREFIXED.some((p) => path === p || path.startsWith(p + "/"))) return prefix + path;
  return path;
}

function rewriteUrl(input: string, prefix: string): string {
  if (!prefix) return input;
  if (input.startsWith("/")) return rewrite(input, prefix);
  try {
    const u = new URL(input, window.location.href);
    if (u.host !== window.location.host) return input;
    const next = rewrite(u.pathname, prefix);
    if (next === u.pathname) return input;
    u.pathname = next;
    return u.toString();
  } catch {
    return input;
  }
}

export function installApiPrefix() {
  if (installed || typeof window === "undefined") return;
  const prefix = apiPrefix();
  if (!prefix) return;
  installed = true;

  const originalFetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    try {
      if (typeof input === "string") return originalFetch(rewriteUrl(input, prefix), init);
      if (input instanceof URL) return originalFetch(rewriteUrl(input.toString(), prefix), init);
      if (input instanceof Request) {
        const next = rewriteUrl(input.url, prefix);
        if (next !== input.url) return originalFetch(new Request(next, input), init);
      }
    } catch {
      /* fall through to the untouched call */
    }
    return originalFetch(input as RequestInfo, init);
  }) as typeof window.fetch;

  const OriginalES = window.EventSource;
  if (OriginalES) {
    const Patched = function (url: string | URL, init?: EventSourceInit) {
      return new OriginalES(rewriteUrl(String(url), prefix), init);
    } as unknown as typeof EventSource;
    Patched.prototype = OriginalES.prototype;
    (Patched as any).CONNECTING = 0; (Patched as any).OPEN = 1; (Patched as any).CLOSED = 2;
    window.EventSource = Patched;
  }

  const OriginalWS = window.WebSocket;
  if (OriginalWS) {
    const PatchedWS = function (url: string | URL, protocols?: string | string[]) {
      return new OriginalWS(rewriteUrl(String(url), prefix), protocols as any);
    } as unknown as typeof WebSocket;
    PatchedWS.prototype = OriginalWS.prototype;
    (PatchedWS as any).CONNECTING = 0; (PatchedWS as any).OPEN = 1;
    (PatchedWS as any).CLOSING = 2; (PatchedWS as any).CLOSED = 3;
    window.WebSocket = PatchedWS;
  }
}
