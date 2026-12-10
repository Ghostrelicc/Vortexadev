// PROMPT-CONFIG-SPLIT.md §2 — Tier A ("config") key list.
//
// These stores are boot-once data: CDN/host addresses, aliases, providers,
// regions, ports, pricing, ACLs, routing defaults, zivpn config. They change
// a handful of times a month, so they must NOT ride the 8 s Tier B poll.
// They are hydrated once, pushed on write, and re-fetched only when a
// `config.changed` event arrives (or on the slow no-SSE safety net).
//
// Shared by the browser (panel-mirror.ts) and the server route
// (src/routes/api/panel/config.ts), so it stays free of server imports.

export const CONFIG_KEYS: readonly string[] = [
  "grvpn.hosts.v1",
  "grvpn.hosts.global-address.v1",
  "grvpn.address-aliases.v1",
  "grvpn.address-profiles.v1",
  "grvpn.infra.providers.v1",
  "grvpn.regions.v1",
  "grvpn.ports.v1",
  "grvpn.invoiceSplits.v1",
  "grvpn.capacity.plan.v1",
  "grvpn.node-routing.v1",
  "grvpn.zivpn.nodeCfg.v1",
  "grvpn.zivpn.obfs.v1",
  "grvpn.nodeProtoRoots.v1",
  "grvpn.nodeSlotDomains.v1",
  "grvpn.nodeHosts.v1",
  "grvpn.nodeHostEntries.v1",
];

const SET = new Set(CONFIG_KEYS);

export function isConfigKey(key: string): boolean {
  return SET.has(key);
}

/** Coarse domain label carried by the `config.changed` event, e.g.
 *  `grvpn.hosts.global-address.v1` → `hosts`. Never a snapshot. */
export function configDomainOf(key: string): string {
  const parts = key.split(".");
  return parts[1] ?? key;
}
