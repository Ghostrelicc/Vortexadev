// Server-backed panel storage: data is persisted in localStorage for instant warm-start
// after closing the browser or tab. We proxy localStorage to an in-memory map
// for ultra-fast runtime access, but we MIRROR writes to the physical disk
// so that the UI can render instantly from cache on the next visit.


/**
 * Replaces window.localStorage with our memory storage for panel-owned keys,
 * while maintaining a physical disk mirror for persistence.
 */
/** Panel-owned localStorage namespaces. */
const PANEL_PREFIXES = ["grvpn.", "auth.", "panel.", "gr.", "user.", "autoscript_"];

/** Freshness stamp for the browser copy of the panel state. */
const STAMP_KEY = "grvpn.localStamp.v1";

/** How long a browser copy may sit untouched before it is thrown away.
 *
 *  It used to be 5 minutes, which meant every panel update/restart (or simply
 *  closing the tab for a coffee) deleted the whole browser copy, and the next
 *  login rebuilt every screen from zero while the server answered. Copies from
 *  a DIFFERENT install are already removed by `enforceInstallIdentity()`, and
 *  the server hydrate replaces every key on boot, so a long TTL is safe: it
 *  only lets the panel paint the last known state instantly. */
export const PANEL_STORAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Drop the browser copy of panel data when it has not been refreshed for more
 * than PANEL_STORAGE_TTL_MS (a week). Reinstalls are fenced by install id.
 */
export function purgeStalePanelStorage(): boolean {
  if (typeof window === "undefined") return false;
  let store: Storage;
  try {
    store = window.localStorage;
  } catch {
    return false;
  }
  let stamp = 0;
  try {
    stamp = Number(store.getItem(STAMP_KEY) || 0);
  } catch {
    stamp = 0;
  }
  const fresh = Number.isFinite(stamp) && stamp > 0 && Date.now() - stamp < PANEL_STORAGE_TTL_MS;
  if (!fresh) {
    try {
      const doomed: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key && key !== STAMP_KEY && PANEL_PREFIXES.some((p) => key.startsWith(p))) doomed.push(key);
      }
      for (const key of doomed) store.removeItem(key);
    } catch {
      /* ignore */
    }
  }
  try {
    store.setItem(STAMP_KEY, String(Date.now()));
  } catch {
    /* ignore */
  }
  return !fresh;
}

/** Which install this browser's cached copy belongs to. Deliberately OUTSIDE
 *  the panel namespaces above, so it survives the wipe it triggers and is
 *  never mirrored to the server. */
const INSTALL_KEY = "panelInstallId.v1";

/** The nodes registry key — a deleted node must never come back from cache. */
const NODES_KEY = "grvpn.nodes.v1";

/** Drop rows for nodes the admin deleted, so cache can't resurrect them. */
function dropDeletedNodes(ids: string[]): void {
  if (!ids.length) return;
  try {
    const raw = window.localStorage.getItem(NODES_KEY);
    if (!raw) return;
    const rows = JSON.parse(raw) as Array<{ id?: string; isMaster?: boolean }>;
    if (!Array.isArray(rows)) return;
    const gone = new Set(ids);
    const keep = rows.filter((r) => r?.isMaster || !gone.has(String(r?.id ?? "")));
    if (keep.length !== rows.length) window.localStorage.setItem(NODES_KEY, JSON.stringify(keep));
  } catch {
    /* malformed cache — the mirror will replace it */
  }
}

/** sessionStorage guard so a wipe can trigger at most one reload per install. */
const RELOAD_GUARD_KEY = "panelInstallReload.v1";

let reloadPending = false;

/** True while the page is reloading after an install-id wipe. Callers stop
 *  all further work (no hydrate, no pushes) until the fresh page loads. */
export function installReloadPending(): boolean {
  return reloadPending;
}

/** Every key currently in browser storage (works through the panel proxy). */
function allKeys(store: Storage): string[] {
  const out = new Set<string>();
  try {
    for (const k of Object.keys(store)) out.add(k);
  } catch {
    /* ignore */
  }
  try {
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k) out.add(k);
    }
  } catch {
    /* ignore */
  }
  return [...out];
}

/** True when this browser holds anything the panel wrote. */
function hasPanelData(store: Storage): boolean {
  return allKeys(store).some(
    (k) => k !== INSTALL_KEY && k !== STAMP_KEY && (PANEL_PREFIXES.some((p) => k.startsWith(p)) || k.startsWith("gr_")),
  );
}

/** Delete EVERYTHING this site stored in the browser, except the install id. */
function wipeAllBrowserData(): void {
  try {
    const store = window.localStorage;
    for (const key of allKeys(store)) {
      if (key === INSTALL_KEY) continue;
      try {
        store.removeItem(key);
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
  try {
    const guard = window.sessionStorage.getItem(RELOAD_GUARD_KEY);
    window.sessionStorage.clear();
    if (guard) window.sessionStorage.setItem(RELOAD_GUARD_KEY, guard);
  } catch {
    /* ignore */
  }
}

/**
 * Decide what to do with this browser's cached copy, given the install id the
 * server reports. Pure so it can be unit-tested.
 *
 *   - "adopt": nothing cached yet (a brand-new browser) — remember the id.
 *   - "keep":  cached copy belongs to this install (same id, e.g. the server was
 *              reinstalled with "keep old data") — leave it alone.
 *   - "wipe":  cached copy belongs to another install (id changed after a fresh
 *              install) or to an unknown one (data but no id) — delete it all.
 */
export function installIdentityAction(
  serverId: string,
  storedId: string | null,
  browserHasPanelData: boolean,
): "adopt" | "keep" | "wipe" {
  if (storedId && storedId === serverId) return "keep";
  if (storedId && storedId !== serverId) return "wipe";
  return browserHasPanelData ? "wipe" : "adopt";
}

/**
 * Fence the browser copy to the install that produced it.
 *
 * The installer mints a UUID on every FRESH install (and keeps the old one when
 * the operator chooses "keep old data"). The browser remembers which UUID its
 * cached copy belongs to. When they differ, every byte this site stored in the
 * browser is deleted and the page reloads once, so no store, query cache or
 * screen can keep running on data from the previous install.
 *
 * Returns true when the cached copy was thrown away.
 */
export async function enforceInstallIdentity(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  try {
    const res = await fetch("/api/public/panel-identity", {
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    if (!res.ok) return false;
    const j = (await res.json()) as { installId?: string; deletedNodes?: string[] };
    const id = String(j?.installId ?? "").trim();
    if (!id) return false;

    let store: Storage;
    try {
      store = window.localStorage;
    } catch {
      return false;
    }
    let prev: string | null = null;
    try {
      prev = store.getItem(INSTALL_KEY);
    } catch {
      prev = null;
    }

    const action = installIdentityAction(id, prev, hasPanelData(store));

    if (action === "wipe") {
      wipeAllBrowserData();
      try {
        store.setItem(INSTALL_KEY, id);
      } catch {
        /* ignore */
      }
      // Modules already loaded the old copy into memory; reload once so the
      // whole app starts again from server truth. The guard stops a loop if
      // the browser refuses to persist the new id.
      let alreadyReloaded = false;
      try {
        alreadyReloaded = window.sessionStorage.getItem(RELOAD_GUARD_KEY) === id;
        window.sessionStorage.setItem(RELOAD_GUARD_KEY, id);
      } catch {
        alreadyReloaded = false;
      }
      if (!alreadyReloaded) {
        try {
          reloadPending = true;
          window.location.reload();
        } catch {
          /* ignore */
        }
      }
      return true;
    }

    if (action === "adopt") {
      try {
        store.setItem(INSTALL_KEY, id);
      } catch {
        /* ignore */
      }
    }
    dropDeletedNodes(Array.isArray(j?.deletedNodes) ? j.deletedNodes.map(String) : []);
    return false;
  } catch {
    return false;
  }
}

/** Keep the stamp moving while the panel is actually open. */
export function startPanelStorageHeartbeat(): void {
  if (typeof window === "undefined") return;
  const g = window as unknown as { __panelStorageHeartbeat?: number };
  if (g.__panelStorageHeartbeat) return;
  const touch = () => {
    try {
      window.localStorage.setItem(STAMP_KEY, String(Date.now()));
    } catch {
      /* ignore */
    }
  };
  g.__panelStorageHeartbeat = window.setInterval(touch, 30_000);
  document.addEventListener("visibilitychange", touch);
  window.addEventListener("pagehide", touch);
  touch();
}

/** Listener for every write that goes through the storage proxy. The mirror
 *  registers here: patching `localStorage.setItem` with defineProperty does
 *  NOT work on a Storage object (the browser stores an item literally named
 *  "setItem" instead), and the proxy's own getItem/setItem answer first, so
 *  edits made in the panel were never queued for the server. */
let writeListener: ((key: string) => void) | null = null;
export function onPanelStorageWrite(fn: (key: string) => void): void {
  writeListener = fn;
}
function notifyWrite(key: string): void {
  try { writeListener?.(key); } catch { /* listener errors never break storage */ }
}

/** True once the proxy is installed (the mirror then uses onPanelStorageWrite). */
export function panelStorageProxied(): boolean {
  return typeof window !== "undefined" && !!(window as unknown as { __panelStorageProxy?: boolean }).__panelStorageProxy;
}

export function injectPanelStorage() {
  if (typeof window === "undefined") return;

  // Stale copies are dropped BEFORE anything reads them.
  purgeStalePanelStorage();
  startPanelStorageHeartbeat();

  const original = window.localStorage;
  const panelPrefixes = PANEL_PREFIXES;
  const memory = new Map<string, string>();


  // Initialize memory from physical disk for instant warm-start
  try {
    for (let i = 0; i < original.length; i++) {
      const key = original.key(i);
      if (key && panelPrefixes.some(p => key.startsWith(p))) {
        const val = original.getItem(key);
        if (val !== null) memory.set(key, val);
      }
    }
  } catch (e) {
    console.error("Failed to warm memory storage from disk:", e);
  }

  const proxy = new Proxy(original, {
    get(target, prop, receiver) {
      if (prop === "getItem") {
        return (key: string) => {
          if (panelPrefixes.some(p => key.startsWith(p))) return memory.get(key) ?? null;
          return target.getItem(key);
        };
      }
      if (prop === "setItem") {
        return (key: string, value: string) => {
          const stringValue = String(value);
          if (panelPrefixes.some(p => key.startsWith(p))) {
            memory.set(key, stringValue);
            target.setItem(key, stringValue);
            notifyWrite(key);
            return;
          }
          target.setItem(key, stringValue);
          notifyWrite(key);
          return;
        };
      }
      if (prop === "removeItem") {
        return (key: string) => {
          if (panelPrefixes.some(p => key.startsWith(p))) {
            memory.delete(key);
            target.removeItem(key);
            notifyWrite(key);
            return;
          }
          target.removeItem(key);
          notifyWrite(key);
          return;
        };
      }
      if (prop === "clear") {
        return () => {
          memory.clear();
          return target.clear();
        };
      }
      if (prop === "key") {
        return (index: number) => {
          const keys = [...memory.keys()];
          if (index < keys.length) return keys[index];
          return target.key(index - keys.length);
        };
      }
      
      const val = target[prop as keyof Storage];
      if (typeof val === "function") {
        return val.bind(target);
      }
      return val;
    }
  });

  try {
    Object.defineProperty(window, "localStorage", {
      value: proxy,
      configurable: true,
      writable: true,
    });
    (window as unknown as { __panelStorageProxy?: boolean }).__panelStorageProxy = true;
  } catch (e) {
    console.warn("Failed to inject panel storage proxy:", e);
  }
}

/** Legacy alias for startPanelMirror */
export function installServerBackedStorage() {
  injectPanelStorage();
  // Return current snapshot for pushEntries
  const out: Record<string, string> = {};
  return out;
}

/** Check if we have data to avoid skeletons */
export function hasWarmPanelState(): boolean {
  if (typeof window === "undefined") return false;
  return Object.keys(window.localStorage).some(k => k.startsWith("grvpn."));
}
