// Single source of truth for per-method node-RPC deadlines.
//
// The server proxy (src/routes/api/public/node-rpc.ts) and the browser client
// (nodeRpc in src/lib/nodes-store.ts) MUST agree: the client used to default
// every call to a 16 s AbortController budget, so `agent.update` - which the
// server happily waits 300 s for - was aborted client-side after 16 s and the
// dashboard reported "Node update failed - TimeoutError: timed out" while the
// node was still legitimately rebuilding. Both sides now read this table, so a
// new long-running method can never silently inherit the short default again.
export const METHOD_TIMEOUT_MS: Record<string, number> = {
  "net.speedtest": 45_000,
  "net.probe": 45_000,
  // 18 paths x (config lookup + upstream dial + HTTP probe) on the node.
  "net.paths": 45_000,
  // Audit + (optionally) a full config re-render, nginx reload and xray restart.
  "net.paths.heal": 180_000,

  "agent.update": 300_000,
  "agent.update_safe": 300_000,
  "node.rebuild": 300_000,
  "node.resync_config": 120_000,
  "node.restart": 120_000,
  "agent.rotate_key": 75_000,
  "reality.settings": 30_000,
  "reality.regenerate": 60_000,
  "node.health": 60_000,
  "backup.snapshot": 120_000,
  "backup.restore_latest": 180_000,
  "users.apply": 90_000,
  "users.push": 90_000,
  "logs.purge": 60_000,
  // journalctl tails. Agents >= 2.3.0 answer inside ~5 s, but an older node
  // still reads its units sequentially (6 s each), so a 20 s deadline expired
  // and the Service logs card reported "TimeoutError: timed out". Wait long
  // enough for a legacy node, still well under nginx's 60 s proxy_read_timeout.
  logs: 45_000,

  "cert.issue": 300_000,
  "firewall.apply": 60_000,
  "system.tune": 60_000,
  // The official Xray installer downloads + unpacks a release, then restarts
  // the service - minutes on a small node, never the 15 s default.
  "xray.install": 300_000,
  "xray.vlessenc": 30_000,
  "xray.profile_keys": 25_000,
  "xray.version": 30_000,
  "xray.asset_chunk": 55_000,
  "xray.profile_check": 50_000,
  "agent.stop": 30_000,
  // Starts a detached job on the node; the node answers right away.
  "service.manage": 30_000,
  "service.manage.status": 15_000,
  "protocol.updates": 30_000,
  ping: 3_000,
};

/** Server-side deadline: unlisted (status-style) methods stay short. */
export const SERVER_DEFAULT_TIMEOUT_MS = 5_000;
/** Client-side deadline for unlisted methods. */
export const CLIENT_DEFAULT_TIMEOUT_MS = 15_000;

/** Deadline for a method, honouring an explicit caller request. */
export function methodTimeoutMs(
  method: string,
  requested?: number,
  fallback = SERVER_DEFAULT_TIMEOUT_MS,
): number {
  const base = METHOD_TIMEOUT_MS[String(method ?? "").toLowerCase()] ?? fallback;
  return Math.min(300_000, Math.max(requested ?? 0, base));
}
