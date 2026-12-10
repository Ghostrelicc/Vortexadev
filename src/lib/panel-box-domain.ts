// The panel box's own node (`local-01`) keeps its domains in panel *settings*,
// not on the node row (see the Hosts page `isPanelBox` note). Config/link
// builders are synchronous and cannot await `api.settings.get()`, so the last
// known panel-box VPN domain is cached here on every settings read. Without it
// the local node fell back to its raw IP in generated configs.

const KEY = "vortexa.panelBoxDomain";

function clean(v: unknown): string {
  const s = String(v ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  // Wildcard roots ("*.example.com") are not dialable hosts.
  if (!s || s.startsWith("*.") || !s.includes(".")) return "";
  return s;
}

let cached: string | null = null;

export function setPanelBoxDomain(...candidates: unknown[]) {
  const next = candidates.map(clean).find(Boolean) ?? "";
  if (!next) return;
  cached = next;
  try { localStorage.setItem(KEY, next); } catch { /* ignore */ }
}

export function getPanelBoxDomain(): string {
  if (cached !== null) return cached;
  try { cached = clean(localStorage.getItem(KEY)); } catch { cached = ""; }
  return cached;
}
