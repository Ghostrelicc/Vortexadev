// Per-node ZIVPN install config: host, SNI, and OBFS source.
// OBFS source can be "panel" (shared global, syncs on rotate) or "custom"
// (this node uses its own value regardless of panel rotations).
import { getZivpnObfs } from "./zivpn-obfs-store";

export type ObfsSource = "panel" | "custom";
export interface ZivpnNodeConfig {
  host?: string;         // blank => resolves to VPN root domain
  sni?: string;          // blank => resolves to host (then VPN root domain)
  obfsSource: ObfsSource;
  customObfs?: string;
  updatedAt: number;
}
type Store = Record<string, ZivpnNodeConfig>;
const KEY = "grvpn.zivpn.nodeCfg.v1";

function read(): Store {
  if (typeof localStorage === "undefined") return {};
  try { const v = JSON.parse(localStorage.getItem(KEY) || "{}"); return v && typeof v === "object" ? v : {}; }
  catch { return {}; }
}
function write(s: Store) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {} }

export function getZivpnNodeConfig(nodeId: string): ZivpnNodeConfig {
  return read()[nodeId] ?? { obfsSource: "panel", updatedAt: 0 };
}
export function setZivpnNodeConfig(nodeId: string, patch: Partial<ZivpnNodeConfig>): ZivpnNodeConfig {
  const s = read();
  const next: ZivpnNodeConfig = { ...(s[nodeId] ?? { obfsSource: "panel", updatedAt: 0 }), ...patch, updatedAt: Date.now() };
  s[nodeId] = next; write(s); return next;
}

/** Resolve the effective host / sni / obfs used by an installed ZIVPN node. */
export function resolveZivpnConfig(
  nodeId: string,
  vpnRootDomain: string,
): { host: string; sni: string; obfs: string; source: ObfsSource } {
  const cfg = getZivpnNodeConfig(nodeId);
  const host = (cfg.host?.trim() || vpnRootDomain || "").trim();
  const sni = (cfg.sni?.trim() || host || "").trim();
  const obfs = cfg.obfsSource === "custom" ? (cfg.customObfs || "") : getZivpnObfs();
  return { host, sni, obfs, source: cfg.obfsSource };
}
