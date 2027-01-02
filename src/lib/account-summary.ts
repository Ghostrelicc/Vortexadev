import {
  formatBytes,
  formatRemaining,
  PROTOCOL_LABELS,
  type Account,
  type ConnectionProfile,
} from "@/lib/api";
import { assignedNodesFor, hostFor } from "@/lib/connection-profiles";
import { countryName, flagFor } from "@/lib/nodes-store";

/** UUID credentials only exist for Xray protocols (SSH / ZiVPN log in by password). */
const isXrayProto = (p: string) => p === "vless" || p === "vmess" || p === "trojan";

// SSH profiles are a single ssh://host:22 string, so the port columns have to
// come from what the node actually listens on: nginx/stunnel on every
// Cloudflare-supported port plus plain SSH on 22.
export const SSH_TLS_PORTS = [443, 2053, 2083, 2087, 2096, 8443, 445, 447, 777];
export const SSH_PLAIN_PORTS = [22, 80, 8080, 8880, 2052, 2082, 2086, 2095];

/**
 * The copied "premium account" card.
 *
 * The Server box lists hosts only — one entry per assigned node for SSH — so a
 * two-node customer sees both servers. Protocol and ports are fleet-wide, not
 * per node, so they get their own Access box instead of hiding under a host
 * list the customer has to scroll past.
 */
export function buildAccountSummary(
  a: Account,
  detail: any,
  limitBytes: number,
  remainingBytes: number,
  profiles: ConnectionProfile[],
): string {
  const line = "─".repeat(38);
  const pad = (k: string, v: string) => `│ ${k.padEnd(12)}: ${v}`;
  // Hosts come from the built profiles, i.e. the nodes this account is really
  // assigned to. `detail.host` is the master's domain and is only a last resort.
  const profileHosts = Array.from(new Set(profiles.map((p) => p.host).filter(Boolean)));
  const host = profileHosts.length ? profileHosts.join(", ") : (detail?.host ?? "—");
  const login = detail?.loginUsername ?? a.username;
  const expires = new Date(a.expiresAt).toLocaleDateString();

  const quota = limitBytes ? formatBytes(limitBytes) : "Unlimited";
  const used = formatBytes(a.usedBytes);
  const remaining = limitBytes ? formatBytes(remainingBytes) : "Unlimited";
  const dn = a.speedDnKbps
    ? `${(a.speedDnKbps / 1000).toFixed(a.speedDnKbps % 1000 ? 1 : 0)} Mbps`
    : "Unlimited";
  const up = a.speedUpKbps
    ? `${(a.speedUpKbps / 1000).toFixed(a.speedUpKbps % 1000 ? 1 : 0)} Mbps`
    : "Unlimited";
  const tlsPorts =
    Array.from(new Set(profiles.filter((p) => p.security === "tls").map((p) => p.port))).join(
      ", ",
    ) || "—";
  const plainPorts =
    Array.from(new Set(profiles.filter((p) => p.security !== "tls").map((p) => p.port))).join(
      ", ",
    ) || "—";
  const isZivpn = a.protocol === "zivpn";
  const zProfile = isZivpn ? profiles[0] : undefined;
  // The ZiVPN app dials the 6000-19999 UDP range and speaks the bundled
  // daemon's built-in Salamander key; config.json's obfs field is ignored.
  const zRange = zProfile?.portRange || "6000-19999";
  const zObfs = zProfile?.obfs || "hu``hqb`c";
  const isSsh = a.protocol === "ssh";
  const ipLimitLabel = `${a.online ?? 0}/${a.ipLimit ? a.ipLimit : "∞"} IPs`;

  // SSH: one entry per assigned node, each with its own root VPN domain.
  const sshNodes = isSsh ? assignedNodesFor(a) : [];
  const sshNodeBlocks = sshNodes.flatMap((n, i) => [
    i > 0 ? "│" : "",
    pad("Node", `${flagFor(n.country)} ${countryName(n.country) || n.country} · ${n.tag || n.id}`.trim()),
    pad("Host", hostFor(n) || "no VPN domain set"),
  ]).filter(Boolean);

  const serverLines = isSsh && sshNodeBlocks.length ? sshNodeBlocks : [pad("Host", host)];

  const accessLines = isZivpn
    ? [pad("Protocol", "ZiVPN UDP"), pad("Port range", zRange), pad("Obfs", zObfs)]
    : [
        pad("Protocol", PROTOCOL_LABELS[a.protocol]),
        pad("TLS ports", isSsh ? SSH_TLS_PORTS.join(", ") : tlsPorts),
        pad("Plain ports", isSsh ? SSH_PLAIN_PORTS.join(", ") : plainPorts),
      ];

  const info = [
    `★ ${PROTOCOL_LABELS[a.protocol]} PREMIUM ACCOUNT ★`,
    "",
    "▸ Account Info",
    `┌${line}`,
    pad("Username", login),
    a.password ? pad(isZivpn ? "UDP password" : "Password", a.password) : "",
    // UUIDs are Xray-only credentials — SSH / ZiVPN accounts don't use them.
    isXrayProto(a.protocol) && a.accountUuid ? pad("Account UUID", a.accountUuid) : "",
    isXrayProto(a.protocol) && a.uuid ? pad("Xray UUID", a.uuid) : "",
    `└${line}`,
    "",
    isSsh && sshNodes.length > 1 ? `▸ Servers (${sshNodes.length} nodes)` : "▸ Server",
    `┌${line}`,
    ...serverLines,
    `└${line}`,
    "",
    "▸ Access",
    `┌${line}`,
    ...accessLines,
    `└${line}`,
    "",
    "▸ Limits",
    `┌${line}`,
    pad("IP limit", ipLimitLabel),
    pad("Quota", quota),
    pad("Used", used),
    pad("Remaining", remaining),
    pad("Down speed", dn),
    pad("Up speed", up),
    pad("Online now", String(a.online ?? 0)),
    `└${line}`,
    "",
    "▸ Validity",
    `┌${line}`,
    pad("Expires", expires),
    pad("Time left", formatRemaining(a.expiresAt)),
    pad("Status", a.status),
    a.telegramId ? pad("Telegram", a.telegramId) : "",
    `└${line}`,
    "",
    detail?.subscriptionUrl ? `Status link: ${detail.subscriptionUrl}` : "",
  ].filter(Boolean);

  info.push("", "✦ Enjoy your service ✦");
  return info.join("\n");
}
