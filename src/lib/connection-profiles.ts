// Build the list of connection profiles surfaced on the account detail page
// and in the /sub/<token> subscription. Sourced from:
//   - account (protocol, uuid/password, transports, cfTlsPort, cfNtlsPort)
//   - nodes-store (which nodes exist, their vpnDomain / panelDomain / ip, xrayTransports)
//   - account-node-scope-store (which nodes / protocols / transports the user is scoped to)
//   - hosts-store (node/protocol/transport/security addresses to advertise)
//
// The old mock userDetail returned zero profiles which made the account
// page look empty for every node except the one the mock hard-coded.
// This module fixes that so every scoped node shows its own vless:// /
// vmess:// / trojan:// / ssh:// strings.

import type { Account, ConnectionProfile } from "@/lib/api";
import { getCachedGlobalXraySettings } from "@/lib/global-xray-settings";
import { ALPN_OPTIONS, FINGERPRINTS, buildConfigLink, buildConfigLinks, buildConfigOutbound, configLabel, managedReverse, effectiveHost, effectiveSni, normalizeConfig, type ConfigProtocol, type ConfigXhttpMode } from "@/lib/node-configs";
import { accountConfigIds, listNodeConfigs } from "@/lib/node-configs-store";
import { REAL_PATHS, XHTTP_MODE_PATHS } from "@/lib/client-paths";
import { sshLoginName } from "@/lib/ssh-login";

import {
  listNodes,
  flagFor,
  countryName,

  type NodeRow,
  type XrayTransport,
} from "@/lib/nodes-store";
import {
  getScope,
  scopeAllowsNode,
  scopeAllowsProtocol,
  scopeAllowsTransport,
  isTransportHiddenOnNode,
} from "@/lib/account-node-scope-store";
import { listHosts, makeSlotKey } from "@/lib/hosts-store";
import { nodeHostSeeds, tlsSafeDomain } from "@/lib/node-host-entries-store";
import {
  resolveSlotDomain,
  getSlotOpts,
  getSlotDomain,
  type Proto as ProtoName,
  type SlotOpts,
  type Transport as SlotTransport,
} from "@/lib/node-proto-roots-store";
import { resolveAddress as resolveGlobalAddress } from "@/lib/address-profiles-store";
import { getPanelBoxDomain } from "@/lib/panel-box-domain";
import { realityForNode, realityLink } from "@/lib/reality-link";
import {
  CF_PLAIN_PORTS,
  CF_TLS_PORTS,
  grpcServiceName,
  isPrivateAddress,
  publicPortsFor,
} from "@/lib/transport-ports";

type Sec = "tls" | "ntls";
type XrayNet = "tcp" | "ws" | "httpupgrade" | "xhttp" | "grpc" | "reality-tcp" | "reality-xhttp";

const XHTTP_MODE_VALUES = ["auto", "packet-up", "stream-up", "stream-one"] as const;

/** xHTTP modes the ACCOUNT was created with — never the node's own list. */
function accountXhttpModes(a: Account): string[] {
  const raw = a.xhttpMode as unknown;
  const list = Array.isArray(raw)
    ? raw.map(String)
    : typeof raw === "string"
      ? raw.split(",")
      : [];
  const clean = list
    .map((m) => m.trim().toLowerCase())
    .filter((m) => (XHTTP_MODE_VALUES as readonly string[]).includes(m));
  return clean.length ? [...new Set(clean)] : ["auto"];
}

// Client-facing paths look like ordinary web endpoints (CDN asset / API /
// media) so VPN traffic does not stand out on the wire. Xray on every node
// listens on these exact paths and nginx proxies them straight through — there
// is no rewrite layer, so client, nginx and xray can never disagree.
//
// The table itself lives in client-paths.ts because the nginx template, the
// node-side audit and the regression test all have to read the same values.


function pathFor(protocol: string, net: XrayNet | string = "ws", xhttpMode?: string): string {
  if (net === "tcp" || net === "grpc" || net === "reality-tcp") return "";
  if (net === "xhttp") {
    const mode = (xhttpMode || "").trim().toLowerCase();
    const hit = XHTTP_MODE_PATHS[mode]?.[protocol];
    if (hit) return hit;
  }
  return REAL_PATHS[net]?.[protocol] ?? REAL_PATHS.ws[protocol] ?? "/";
}

export function hostFor(n: NodeRow): string {
  // A client config may only ever carry a VPN hostname. The node's panel/RPC
  // domain is a control-plane hostname (it points at the panel box, not at this
  // node's Xray front) and using it silently produced links that dial the panel
  // — that is why the local node showed the panel domain.
  //
  // Never fall back to the node IP. A subscription is a client-facing document;
  // publishing a public IP here leaks infrastructure details, while publishing
  // a private one produces an unusable profile. Nodes without a configured VPN
  // hostname are intentionally omitted and reported to the administrator.
  const dialable = (v?: string) => {
    const s = (v ?? "").trim().toLowerCase();
    if (!s || s.startsWith("*.")) return "";
    return isPrivateAddress(s) ? "" : s;
  };
  const isPanelBox = !!n.isMaster || n.id === "local-01";
  return dialable(n.vpnDomain) || (isPanelBox ? dialable(getPanelBoxDomain()) : "");
}

/** Loud, actionable reason a node cannot produce configs yet. */
export function missingVpnAddressReason(n: NodeRow): string | null {
  if (hostFor(n)) return null;
  const priv = (n.ip || "").trim();
  if (priv && isPrivateAddress(priv)) {
    return `${n.id}: only a private address (${priv}) is known — set the node's VPN domain; a private/LAN IP is never published to users.`;
  }
  return `${n.id}: no VPN domain configured — set the node's VPN domain; the panel/RPC domain and raw IP are never used for client configs.`;
}

function nodeHasTransport(n: NodeRow, proto: string, net: XrayNet): boolean {
  // Trust the account scope: if the admin assigned this node + protocol +
  // transport to the user, advertise it. The node.xrayTransports list is
  // only an "installed by default" hint; a node running xray can serve any
  // xray transport on demand, so filtering here previously hid nodes that
  // were freshly added with a short default transport list.
  void n;
  void proto;
  void net;
  return true;
}

function xrayNetsForAccount(a: Account): XrayNet[] {
  const all: XrayNet[] = ["tcp", "ws", "httpupgrade", "xhttp", "grpc", "reality-tcp", "reality-xhttp"];
  // The backend may hand back a CSV string ("ws,xhttp") or protocol-prefixed
  // keys ("vless-ws"). Normalise both, otherwise nothing matched and the page
  // silently fell back to the master-only backend profiles.
  const rawValue = a.transports as unknown;
  const rawList = Array.isArray(rawValue)
    ? rawValue.map(String)
    : typeof rawValue === "string"
      ? rawValue.split(",")
      : [];
  const norm = rawList
    .map((t) =>
      t
        .trim()
        .toLowerCase()
        .replace(/^(vless|vmess|trojan)-/, ""),
    )
    .filter((t): t is XrayNet => (all as string[]).includes(t));
  // No recorded transport (legacy account, or the backend dropped the list)
  // must NOT explode into every transport — that is what showed HTTP Upgrade /
  // xHTTP cards to an admin who only ticked WebSocket. WS is the safe default.
  const set = norm.length ? norm : (["ws"] as XrayNet[]);
  return all.filter((t) => set.includes(t));
}

function displayName(a: Account, node: NodeRow, net: string, sec: Sec, aliasName?: string): string {
  const cc = (node.country || "XX").toUpperCase();
  const flag = flagFor(cc);
  const combo = `${a.protocol.toUpperCase()} - ${net.toUpperCase()} - ${sec === "tls" ? "TLS" : "NTLS"}`;
  // Flag + FULL country name (Italy, Netherlands …), then
  // PROTO - TRANSPORT - TLS/NTLS - user. Used for both the connection strings
  // and the subscription entries so a client's server list reads the same
  // everywhere instead of showing a bare two-letter code.
  const head = `${flag} ${countryName(cc) || cc}`.trim();

  const parts = [head, combo, a.username];
  if (aliasName) parts.push(aliasName);

  return parts.join(" - ");
}


/** Extra, non-address knobs a slot may carry. `sni` doubles as the Host header:
 *  on a CDN/fronted path the TLS name and the HTTP host must stay the node's
 *  real domain even when the connect ADDRESS points somewhere else. */
type LinkOpts = { sni?: string; host?: string; path?: string; xhttpMode?: string; client?: SlotOpts; reality?: { publicKey: string; shortId: string; serverName: string; fingerprint?: string } };

function xrayLink(
  a: Account,
  node: NodeRow,
  host: string,
  port: number,
  net: XrayNet,
  sec: Sec,
  aliasName?: string,
  opts: LinkOpts = {},
): string {
  // TCP and gRPC are path-less transports. TCP carries no HTTP layer at all,
  // and gRPC is addressed by `serviceName`, not by a URL path. A caller (host
  // alias / slot override) may still hand us a WS/xHTTP path, so drop it here
  // instead of trusting opts — attaching /stream to a raw-TCP config made
  // clients send an HTTP request into a raw inbound and fail the handshake.
  const pathless = net === "tcp" || net === "grpc" || net === "reality-tcp";
  const path = pathless ? "" : (opts.path ?? pathFor(a.protocol, net, opts.xhttpMode));
  const serviceName = net === "grpc" ? grpcServiceName(a.protocol) : "";
  const qualifier = [aliasName, opts.xhttpMode].filter(Boolean).join(" · ") || undefined;
  const ps = displayName(a, node, net, sec, qualifier);
  // The ADDRESS is only where the client dials. The Host header / SNI are a
  // separate identity and default to the address only when nothing else is
  // configured — setting a global address used to rewrite host+sni too, which
  // broke every CDN-fronted config.
  const serverName = (opts.sni || "").trim() || (opts.host || "").trim() || host;
  const hostHeader = (opts.host || "").trim() || serverName;
  const alpn = ALPN_OPTIONS.find((value) => value === opts.client?.alpn) || (net === "grpc" ? "h2" : net === "tcp" ? "http/1.1" : "");
  const fingerprint = FINGERPRINTS.find((value) => value === opts.client?.fingerprint);
  const cipher = opts.client?.vmessCipher;
  // allowInsecure only means anything for TLS — an NTLS config never
  // validates a certificate in the first place.
  if (a.protocol === "vmess") {
    const cfg = {
      v: "2",
      ps,
      add: host,
      port,
      id: a.uuid,
      aid: 0,
      net,
      // vmess JSON has no `serviceName` field: clients read the gRPC service
      // out of `path` and the gun/multi choice out of `type`.
      type: net === "grpc" ? "gun" : "none",
      host: hostHeader,
      ...(serviceName ? { path: serviceName } : path ? { path } : {}),
      tls: sec === "tls" ? "tls" : "",
      sni: sec === "tls" ? serverName : "",
      ...(sec === "tls" && alpn ? { alpn } : {}),
      ...(sec === "tls" && fingerprint ? { fp: fingerprint } : {}),
      ...(cipher === "auto" || cipher === "aes-128-gcm" || cipher === "chacha20-poly1305" ? { scy: cipher } : {}),
      ...(net === "xhttp" && opts.xhttpMode ? { mode: opts.xhttpMode } : {}),
    };
    try {
      return "vmess://" + btoa(JSON.stringify(cfg));
    } catch {
      return "";
    }
  }
  const params = new URLSearchParams();
  params.set("encryption", "none");
  params.set("type", net);
  const reality = (net === "reality-tcp" || net === "reality-xhttp") ? opts.reality : undefined;
  params.set("security", reality ? "reality" : (sec === "tls" ? "tls" : "none"));
  params.set("host", hostHeader);
  if (net === "xhttp" && opts.xhttpMode) params.set("mode", opts.xhttpMode);
  if (net === "tcp" || net === "reality-tcp") params.set("headerType", "none");
  // Global `vlessDisableFlow` suppresses flow in links just like the node
  // generator suppresses it on the inbounds, so links stay dialable.
  const flowDisabled = getCachedGlobalXraySettings()?.vlessDisableFlow === true;
  if (reality) { params.set("pbk", reality.publicKey); params.set("sid", reality.shortId); params.set("fp", reality.fingerprint || "chrome"); params.set("sni", reality.serverName); if (net === "reality-tcp" && !flowDisabled) params.set("flow", "xtls-rprx-vision"); }
  if (net === "grpc") {
    // Without serviceName the client dials /Tun on the default service and the
    // node's gRPC inbound (serviceName cdn/api/static) never matches — that is
    // why gRPC "did not work" everywhere. `gun` is the mode every client
    // supports; the node enables multiMode so both are accepted.
    params.set("serviceName", serviceName);
    params.set("mode", "gun");
    params.set("authority", serverName);
  }
  // XTLS Vision rides raw TCP + TLS only; never on ws / grpc / xhttp / vmess.
  const flow = String((a as { flow?: string }).flow ?? "").trim();
  if (a.protocol === "vless" && net === "tcp" && sec === "tls" && flow && !flowDisabled) params.set("flow", flow);
  if (sec === "tls" && !reality) {
    params.set("sni", serverName);
    params.set("fp", fingerprint || "chrome");
    // gRPC is HTTP/2 only: without an h2 ALPN offer the TLS front negotiates
    // http/1.1 and the gRPC stream is rejected before any frame is sent.
    if (alpn) params.set("alpn", alpn);
  }
  // URLSearchParams already percent-encodes; passing a pre-encoded path made
  // clients see %252F instead of /.
  if (path) params.set("path", path);
  const scheme = a.protocol === "trojan" ? "trojan" : "vless";
  const auth = a.protocol === "trojan" ? a.password || a.uuid : a.uuid;
  return `${scheme}://${auth}@${host}:${port}?${params.toString()}#${encodeURIComponent(ps)}`;
}

function xrayProfile(
  a: Account,
  node: NodeRow,
  host: string,
  port: number,
  net: XrayNet,
  sec: Sec,
  aliasName?: string,
  opts: LinkOpts = {},
): ConnectionProfile {
  const link = xrayLink(a, node, host, port, net, sec, aliasName, opts);
  const qualifier = [aliasName, opts.xhttpMode].filter(Boolean).join(" · ") || undefined;
  const path = net === "tcp" ? "" : net === "grpc" ? grpcServiceName(a.protocol) :
    (opts.path ?? pathFor(a.protocol, net, opts.xhttpMode));
  const { client, ...endpoint } = opts;
  const cipher = client?.vmessCipher;
  const setting = client?.clientOptions?.outbound && net !== "reality-tcp" && net !== "reality-xhttp" ? normalizeConfig(node.id, {
    id: "builtin-profile", protocol: a.protocol as ConfigProtocol, transport: net,
    security: sec, address: host, host: opts.host || opts.sni || host, sni: opts.sni || opts.host || host,
    headerHost: opts.host || opts.sni || host, port, path, xhttpMode: opts.xhttpMode as ConfigXhttpMode,
    fingerprint: client.fingerprint, alpn: client.alpn,
    vmessCipher: cipher === "aes-128-gcm" || cipher === "chacha20-poly1305" ? cipher : "auto",
    advancedTransport: { outbound: client.clientOptions.outbound },
  }) : null;
  return {
    id: `xray-${node.id}-${net}-${opts.xhttpMode || "default"}-${sec}-${aliasName || "default"}`,
    name: displayName(a, node, net, sec, qualifier),
    type: a.protocol,
    params: endpoint as any,
    uri: link,
    label: displayName(a, node, net, sec, qualifier),
    network: net,
    security: sec === "tls" ? "tls" : "none",
    host,
    port,
    // TCP has no path; gRPC advertises a serviceName instead of one.
    path,
    nodeId: node.id,
    country: node.country,
    link,
    text: link,
    ...(setting ? { xrayOutbound: buildConfigOutbound(setting, { ...a, protocol: setting.protocol }, host) } : {}),
  };

}


function sshProfile(
  a: Account,
  node: NodeRow,
  port: number,
  network: "tcp" | "ws",
  security: "none" | "tls",
  aliasName?: string,
  hostOverride?: string,
): ConnectionProfile {
  const host = hostOverride || resolveSlotDomain(node.id, "ssh", "tcp", "tls", hostFor(node));
  // Nodes only create `grvpn-<username>`; the plain-username alias is gone,
  // so the profile must advertise the prefixed login or auth fails.
  const login = sshLoginName(a.username, a.id);
  const link = network === "ws" ? `ssh-ws://${login}:${a.password ?? ""}@${host}:${port}/?security=${security}` : `ssh://${login}:${a.password ?? ""}@${host}:${port}`;
  return {
    id: `ssh-${node.id}-${network}-${security}-${port}-${aliasName || 'default'}`,
    name: displayName(a, node, network, security === "tls" ? "tls" : "ntls", aliasName),
    type: "ssh",
    params: { hostOverride } as any,
    uri: link,
    label: displayName(a, node, network, security === "tls" ? "tls" : "ntls", aliasName),
    network,
    security,
    host,
    port,
    path: network === "ws" ? "/" : "",
    username: login,
    password: a.password,
    nodeId: node.id,
    country: node.country,
    link,
    text: link,
  };

}

function hostSlotAddresses(
  accountId: string,
  nodeId: string,
  protocol: string,
  transport: string,
  slotKey: string,
): Array<{ addr: string; name: string }> {
  return listHosts()
    .filter((host) => {
      if (host.nodeIds?.length && !host.nodeIds.includes(nodeId)) return false;
      if (host.accountIds?.length && !host.accountIds.includes(accountId)) return false;
      if (host.protocols?.length && !host.protocols.includes(protocol)) return false;
      if (protocol !== "ssh" && host.transports?.length && !host.transports.includes(transport))
        return false;
      return true;
    })
    .map((host) => {
      const addr = host.perSlot[nodeId]?.[slotKey] || host.perNode[nodeId] || host.address;
      return { addr: addr.trim(), name: host.name };
    })
    .filter((item) => item.addr.length > 0);
}

/** A node registered by the installer/heartbeat may have no explicit protocol
 *  list yet. Missing/empty = it runs the full stack, not "nothing". */
function nodeRuns(n: NodeRow, proto: "ssh" | "xray" | "zivpn"): boolean {
  const list = n.protocols ?? [];
  if (!list.length) return true;
  return list.includes(proto);
}

/** Why a node produced no config strings for this account. Empty = it did. */
/** Nodes this account is actually advertised on, in panel order. */
export function assignedNodesFor(a: Account): NodeRow[] {
  const group: "ssh" | "xray" | "zivpn" =
    a.protocol === "ssh" ? "ssh" : a.protocol === "zivpn" ? "zivpn" : "xray";
  return listNodes().filter(
    (n) =>
      n.status !== "disabled" &&
      scopeAllowsNode(a, n.id, n) &&
      scopeAllowsProtocol(a, n.id, group),
  );
}

/**
 * What the "Host" field should read for this account.
 *
 * The backend `detail.host` is always the MASTER's own domain — it has no idea
 * which nodes the admin scoped the account to, so an SSH user assigned only to
 * the Italy node used to see the local/master VPN domain. Derive it from the
 * account's real assignment instead:
 *   1 node   -> that node's own VPN domain/address
 *   N nodes  -> "N nodes", with the node names listed underneath
 */
export function accountHostLabel(
  a: Account,
  fallback?: string,
): { value: string; sub: string; nodeNames: string[] } {
  const nodes = assignedNodesFor(a);
  const nodeNames = nodes.map((n) => {
    const flag = flagFor(n.country);
    return `${flag ? `${flag} ` : ""}${n.tag || n.id}`;
  });
  const addressOf = (n: NodeRow) =>
    a.protocol === "ssh"
      ? resolveSlotDomain(n.id, "ssh", "tcp", "tls", hostFor(n))
      : hostFor(n);
  if (nodes.length === 1) {
    return { value: addressOf(nodes[0]), sub: nodeNames[0], nodeNames };
  }
  if (nodes.length > 1) {
    return { value: `${nodes.length} nodes`, sub: nodeNames.join(" · "), nodeNames };
  }
  return { value: fallback || "—", sub: "no node assigned", nodeNames };
}

export function explainNodeGaps(a: Account): { nodeId: string; reason: string }[] {
  const out: { nodeId: string; reason: string }[] = [];
  const built = buildProfilesFor(a);
  const have = new Set(built.map((p) => p.nodeId));
  for (const n of listNodes()) {
    if (have.has(n.id)) continue;
    if (n.status === "disabled") {
      out.push({ nodeId: n.id, reason: "node is disabled" });
      continue;
    }
    if (!scopeAllowsNode(a, n.id, n)) {
      out.push({
        nodeId: n.id,
        reason:
          n.provisioned === false
            ? "node not yet assigned to any user"
            : "not selected for this user",
      });
      continue;
    }
    const group: "ssh" | "xray" | "zivpn" =
      a.protocol === "ssh" ? "ssh" : a.protocol === "zivpn" ? "zivpn" : "xray";
    if (!nodeRuns(n, group)) {
      out.push({ nodeId: n.id, reason: `node does not run ${group}` });
      continue;
    }
    if (!scopeAllowsProtocol(a, n.id, group)) {
      out.push({ nodeId: n.id, reason: `${group} not allowed for this user` });
      continue;
    }
    const noAddress = missingVpnAddressReason(n);
    if (noAddress) {
      out.push({ nodeId: n.id, reason: "no VPN domain set — open this node and set its root VPN domain" });
      continue;
    }
    if (group === "xray") {
      const nets = xrayNetsForAccount(a);
      const blocked = nets.filter(
        (net) => !scopeAllowsTransport(a, n.id, `${a.protocol}-${net}` as XrayTransport),
      );
      if (blocked.length === nets.length) {
        out.push({
          nodeId: n.id,
          reason: `no allowed transport (${nets.join(", ") || "none selected"})`,
        });
        continue;
      }
      const hidden = nets.filter((net) =>
        isTransportHiddenOnNode(a, n.id, `${a.protocol}-${net}` as XrayTransport),
      );
      if (hidden.length === nets.length) {
        out.push({ nodeId: n.id, reason: "all transports hidden on this node" });
        continue;
      }
    }
    out.push({ nodeId: n.id, reason: "no matching transport/host" });
  }
  return out;
}

/** Rewrite the display name carried INSIDE a config string.
 *  vmess keeps it in the base64 JSON (`ps`), everything else in the URL
 *  fragment. Client apps (v2rayNG, NekoBox, Hiddify…) refuse to import a
 *  profile whose name already exists — "… is the duplicate name" — so the
 *  name we render and the name we ship must both be unique. */
function withLabel(link: string, label: string): string {
  if (!link) return link;
  if (link.startsWith("vmess://")) {
    try {
      const cfg = JSON.parse(atob(link.slice("vmess://".length)));
      cfg.ps = label;
      return "vmess://" + btoa(JSON.stringify(cfg));
    } catch {
      return link;
    }
  }
  const hash = link.indexOf("#");
  const base = hash === -1 ? link : link.slice(0, hash);
  return `${base}#${encodeURIComponent(label)}`;
}

/** Make every profile name unique inside one account's list.
 *  Two nodes in the same country, or the same node reached through a host
 *  alias, produced byte-identical names (flag + CC + PROTO-NET-TLS + user) and
 *  the client rejected the whole subscription on the second one. Qualify the
 *  collisions with what actually differs: node tag/city, then port, then a
 *  counter as a last resort. */
function uniqueLabels(profiles: ConnectionProfile[]): ConnectionProfile[] {
  const counts = new Map<string, number>();
  for (const p of profiles) counts.set(p.label, (counts.get(p.label) ?? 0) + 1);
  const used = new Set<string>();
  return profiles.map((p) => {
    let label = p.label;
    if ((counts.get(p.label) ?? 0) > 1 || used.has(label)) {
      const node = listNodes().find((n) => n.id === p.nodeId);
      const qualifier =
        (node?.city || "").trim() || (node?.tag || "").trim() || p.nodeId || "";
      const candidates = [
        qualifier ? `${p.label} - ${qualifier}` : "",
        qualifier ? `${p.label} - ${qualifier} - ${p.port}` : `${p.label} - ${p.port}`,
        `${p.label} - ${p.host}:${p.port}`,
      ].filter(Boolean);
      label = candidates.find((c) => !used.has(c)) ?? p.label;
      let n = 2;
      while (used.has(label)) label = `${candidates[0] || p.label} (${n++})`;
    }
    used.add(label);
    if (label === p.label) return p;
    const link = withLabel(p.link, label);
    return { ...p, label, link, text: link };
  });
}

/** Links for the named configs the admin ticked on this account. Picking a
 *  config is an explicit choice of that node + inbound, so it does not depend
 *  on the account's node scope, duplicate-row collapsing or the account's own
 *  built-in transport selections. Configs must still match the account's
 *  protocol because the node only installs matching clients. */
export function customConfigProfilesFor(a: Account): ConnectionProfile[] {
  if (!["vless", "vmess", "trojan"].includes(a.protocol)) return [];
  const picked = new Set(accountConfigIds(a));
  if (!picked.size) return [];
  const out: ConnectionProfile[] = [];
  for (const n of listNodes()) {
    if (n.status === "disabled") continue;
    for (const c of listNodeConfigs(n.id, n.uuid)) {
      if (!c.enabled || !picked.has(c.id) || c.protocol !== a.protocol) continue;
      if (c.fleetGlobal && !scopeAllowsNode(a, n.id, n)) continue;
      const root = hostFor(n);
      const host = effectiveHost(c, root);
      if (!(c.address || host)) continue;
      const remark = `${flagFor(n.country)} ${c.name}`.trim();
      let pbk = "";
      if (c.security === "reality") {
        pbk = realityForNode([n.id, (n as { uuid?: string }).uuid], root)?.tcp?.publicKey ?? "";
        if (!pbk) continue; // no key reported by this node yet — a link without pbk cannot connect
      }
      const account = { protocol: c.protocol, username: a.username, uuid: a.uuid, password: a.password, flow: a.flow };
      const reverse = managedReverse(c);
      const outbound = buildConfigOutbound(c, account, root, pbk);
      // Each external proxy front produces its own share link, dialing the front
      // instead of the node; profiles without fronts produce the single node link.
      const links = reverse ? [{ link: "", remark: configLabel(c), index: -1 }]
        : buildConfigLinks(c, account, root, remark, pbk).map((entry, index) => ({ ...entry, index }));
      for (const entry of links) {
        const link = entry.link;
        if (!link && !reverse) continue;
        const front = "endpoint" in entry ? entry.endpoint : undefined;
        const security = (front?.forceTls === "tls" ? "tls"
          : front?.forceTls === "none" ? "none"
          : front?.forceTls === "same" ? (c.security === "ntls" ? "none" : c.security)
          : (c.security === "ntls" ? "none" : c.security)) as ConnectionProfile["security"];
        const name = configLabel(c);
        const label = front?.remark ? `${name} - ${front.remark}` : name;
        out.push({
          id: (c.fleetGlobal ? `cfg-${c.id}-${n.id}` : `cfg-${c.id}`) + (entry.index >= 0 ? `-ep${entry.index}` : ""),
          name,
          type: c.protocol,
          params: {},
          uri: link,
          xrayOutbound: outbound,
          xrayClientConfig: reverse ? {
            outbounds: [{ protocol: "freedom", tag: "reverse-direct" }, { ...outbound, tag: "reverse-tunnel" }],
            routing: { rules: [{ type: "field", inboundTag: ["reverse-in-" + c.id], outboundTag: "reverse-direct" }] },
          } : undefined,
          reverseListenPort: reverse?.listenPort,
          label,
          network: c.transport,
          security,
          host: front?.dest || host,
          port: front?.port || c.port,
          path: c.path,
          nodeId: n.id,
          country: n.country,
          link,
          text: link,
          address: front?.dest || c.address || host,
          sni: security === "tls" ? (front?.sni || effectiveSni(c, root)) : undefined,
        } as ConnectionProfile);
      }
    }
  }
  return out;
}

export function buildProfilesFor(a: Account): ConnectionProfile[] {
  const allNodes = listNodes().filter((n) => n.status !== "disabled");
  // The same physical node can end up registered twice (seeded local row +
  // installer/heartbeat registration), which duplicated every config it
  // produced. hostFor() only returns ONE field (vpnDomain || ip || panelDomain),
  // so two rows for the same box — one with only an IP, one with a domain —
  // produced different keys and both survived. Compare ALL host-identifying
  // fields and collapse rows that share any of them within the same country.
  const seenIdent = new Map<string, string>(); // ident -> kept node id
  const nodes: NodeRow[] = [];
  for (const n of allNodes) {
    const cc = (n.country || "").toUpperCase();
    const idents = [n.vpnDomain, n.ip, n.panelDomain]
      .map((v) => (v || "").trim().toLowerCase())
      .filter(Boolean)
      .map((v) => `${v}|${cc}`);
    if (idents.some((k) => seenIdent.has(k))) continue;
    if (!idents.length) idents.push(`${n.id.toLowerCase()}|${cc}`);
    for (const k of idents) seenIdent.set(k, n.id);
    nodes.push(n);
  }

  const scope = getScope(a);
  const wantedNodes = nodes.filter((n) => scopeAllowsNode(a, n.id, n));
  if (wantedNodes.length === 0) return finalizeProfiles(customConfigProfilesFor(a));

  // Which public port(s) each config is advertised on. A concrete cfTlsPort /
  // cfNtlsPort is always respected; 0 ("All CF ports") fans out over every
  // Cloudflare-proxyable port the node actually listens on. Raw-TCP VMess has
  // its own dedicated ports — see src/lib/transport-ports.ts.
  const portsFor = (net: XrayNet, sec: Sec): number[] =>
    publicPortsFor(a.protocol, net, sec, sec === "tls" ? a.cfTlsPort : a.cfNtlsPort);

  const sshPortsFor = (n: NodeRow) => ({
    tcp: Number(n.sshPort) > 0 ? Number(n.sshPort) : 22,
    tls: n.sshWsTlsPorts?.length ? n.sshWsTlsPorts : [...CF_TLS_PORTS],
    plain: n.sshWsPlainPorts?.length ? n.sshWsPlainPorts : [...CF_PLAIN_PORTS],
  });


  const out: ConnectionProfile[] = [];
  void scope; // read for side effect via helpers

  for (const n of wantedNodes) {
    // No usable VPN address → emit nothing for this node instead of quietly
    // substituting the panel domain / node id, which produced links that
    // handshaked against the panel's web server ("unexpected response version").
    const reason = missingVpnAddressReason(n);
    if (reason) {
      console.warn(`[configs] skipped ${reason}`);
      continue;
    }
    if (a.protocol === "ssh") {
      if (!scopeAllowsProtocol(a, n.id, "ssh")) continue;
      if (!nodeRuns(n, "ssh")) continue;
      const ports = sshPortsFor(n);
      const addSshProfiles = (aliasName?: string, hostOverride?: string) => {
        out.push(sshProfile(a, n, ports.tcp, "tcp", "none", aliasName, hostOverride));
        for (const port of ports.tls) out.push(sshProfile(a, n, port, "ws", "tls", aliasName, hostOverride));
        for (const port of ports.plain) out.push(sshProfile(a, n, port, "ws", "none", aliasName, hostOverride));
      };
      // Node's own address first, then any extra host aliases.
      addSshProfiles();
      const ownSsh = resolveSlotDomain(n.id, "ssh", "tcp", "tls", hostFor(n));
      const seenSsh = new Set([ownSsh]);
      for (const host of hostSlotAddresses(
        a.id,
        n.id,
        "ssh",
        "tcp",
        makeSlotKey("ssh", "tcp", "tls"),
      )) {
        if (seenSsh.has(host.addr)) continue;
        seenSsh.add(host.addr);
        addSshProfiles(host.name, host.addr);
      }
      continue;
    }
    if (a.protocol === "zivpn") continue;
    if (!["vless", "vmess", "trojan"].includes(a.protocol)) continue;
    if (!scopeAllowsProtocol(a, n.id, "xray")) continue;
    if (!nodeRuns(n, "xray")) continue;

    const nets = xrayNetsForAccount(a).filter((net) => {
      if (!nodeHasTransport(n, a.protocol, net)) return false;
      const key = `${a.protocol}-${net}` as XrayTransport;
      if (isTransportHiddenOnNode(a, n.id, key)) return false;
      return scopeAllowsTransport(a, n.id, key);
    });
    if (nets.length === 0) continue;

    for (const net of nets) {
      if (net === "reality-tcp" || net === "reality-xhttp") {
        // REALITY: VLESS only, :443 only, and only once the node reported keys.
        if (a.protocol !== "vless") continue;
        const host = hostFor(n);
        const r = realityForNode([n.id, n.uuid], host);
        const hop = net === "reality-tcp" ? r?.tcp : r?.xhttp;
        if (!hop || !host) continue;
        const addressOverride = getSlotDomain(n.id, "vless", net, "tls");
        const slot = getSlotOpts(n.id, "vless", net, "tls");
        const dial = addressOverride || (!a.cdnOnly && r?.directAddress) || host;
        const kind = net === "reality-tcp" ? "TCP" : "XHTTP - stream-one";
        const cc = (n.country || "XX").toUpperCase();
        const label = `${flagFor(cc)} ${countryName(cc) || cc} - VLESS - ${kind} - REALITY - ${a.username}`.trim();
        const link = realityLink({
          uuid: a.uuid ?? "",
          host: dial,
          hostHeader: slot.host,
          net,
          hop,
          flow: String((a as { flow?: string }).flow ?? ""),
          remark: label,
        });
        out.push({
          id: `xray-${n.id}-${net}-reality`,
          name: label,
          type: a.protocol,
          params: {} as any,
          uri: link,
          label,
          network: net,
          security: "reality" as any,
          host: dial,
          port: hop.port ?? 443,
          path: net === "reality-xhttp" ? pathFor("vless", "xhttp", "stream-one") : "",
          nodeId: n.id,
          country: n.country,
          link,
          text: link,
        });
        continue;
      }
      const seen = new Set<string>();
      // The modes the ADMIN picked for this account decide which xHTTP configs
      // exist. The node list is only a capability hint, so a node that still
      // advertises "auto" can no longer collapse a two-mode account into one.
      const nodeModes = (Array.isArray(n.xhttpMode) ? n.xhttpMode : [n.xhttpMode])
        .map((m) => String(m || "").trim().toLowerCase())
        .filter(Boolean);
      const wanted = accountXhttpModes(a);
      const allowed = nodeModes.length
        ? wanted.filter((m) => nodeModes.includes(m))
        : wanted;
      const xhttpModes: Array<string | undefined> =
        net === "xhttp" ? (allowed.length ? allowed : wanted) : [undefined];
      for (const xhttpMode of xhttpModes) for (const sec of ["tls", "ntls"] as const) {
        // gRPC rides HTTP/2, which the node only negotiates through ALPN on
        // its TLS listeners — a plaintext gRPC link would never connect, so
        // it is not advertised at all.
        if ((net === "grpc" || net === "tcp") && sec === "ntls") continue;

        // Per-slot domain override (protocol × transport × security), then the
        // per-protocol root, then the node's own domain/IP.
        // Global (protocol+transport) address profile with per-node override,
        // falling back to the existing per-slot/root domain resolution and
        // finally the node's own domain/IP. TLS/NTLS never changes the
        // address itself — only the port + security flag below do.
        const rawSlotDomain = resolveSlotDomain(
          n.id,
          a.protocol as ProtoName,
          net as SlotTransport,
          sec,
          hostFor(n),
          xhttpMode,
        );
        const perSlotFallback = sec === "tls" ? tlsSafeDomain(n.id, rawSlotDomain, hostFor(n)) : rawSlotDomain;
        const resolved = resolveGlobalAddress(n.id, a.protocol, net, { host: perSlotFallback }, xhttpMode);
        const resolvedHost = resolved.host && sec === "tls" ? tlsSafeDomain(n.id, resolved.host, perSlotFallback) : resolved.host;
        const slotHost = resolvedHost || perSlotFallback;
        // Per-config TLS knobs set on the Hosts page (SNI / allowInsecure).
        const slotTls = getSlotOpts(
          n.id,
          a.protocol as ProtoName,
          net as SlotTransport,
          sec,
          xhttpMode,
        );
        // An address profile changes the ADDRESS only. The Host header / SNI
        // keep the node's real domain unless the profile sets `sni` explicitly,
        // so pointing the address at a CDN edge or bug-host still handshakes.
        const slotOpts: LinkOpts = {
          sni: sec === "tls" ? (slotTls.sni || slotTls.host || perSlotFallback) : perSlotFallback,
          host: slotTls.host || undefined,
          xhttpMode,
          client: slotTls,
        };
        // The node's OWN address always comes first. Host aliases are EXTRA
        // addresses advertised on top of it — never a replacement, otherwise a
        // global (all-nodes) host made every node emit the master's domain.
        const seeds: Array<{ addr: string; name: string; sni?: string; allowInsecure?: boolean }> = [
          { addr: net === "tcp" && !a.cdnOnly && !resolved.host && !getSlotDomain(n.id, a.protocol as ProtoName, net as SlotTransport, sec, xhttpMode)
              ? realityForNode([n.id, n.uuid])?.directAddress || slotHost : slotHost, name: "" },
          // Per-node hosts (panel → Hosts). Scoped to THIS node only.
          ...nodeHostSeeds(n.id, a.protocol, net, sec).filter((h) => h.addr !== slotHost),
          ...hostSlotAddresses(
            a.id,
            n.id,
            a.protocol,
            net,
            makeSlotKey(a.protocol, net, sec),
          ).filter((host) => host.addr !== slotHost),
        ];
        for (const s of seeds) {
          // A host alias is an extra ADDRESS, not an extra port set: fan the
          // node's own address out over every allowed port, and keep aliases on
          // the primary port so a CDN alias list does not explode.
          let ports = portsFor(net, sec);
          if (net === "tcp") {
            const facts = realityForNode([n.id, n.uuid]);
            if (facts?.tcpTlsPorts) {
              const available = a.protocol === "vmess"
                ? (facts.vmessTcpTlsPort ? [facts.vmessTcpTlsPort] : [])
                : facts.tcpTlsPorts;
              ports = ports.filter((port) => available.includes(port));
              if (!ports.length) ports = available.slice(0, 1);
            }
          }
          const seedPorts = s.name ? ports.slice(0, 1) : ports;
          for (const port of seedPorts) {
            // The mode belongs in the key: without it a two-mode xHTTP account
            // on one address kept only the first mode.
            const key = `${s.addr}|${port}|${net}|${xhttpMode ?? "-"}|${sec}|${s.name}`;
            if (seen.has(key)) continue;
            seen.add(key);
            // Host aliases are their own identity: they carry their own name in
            // both address and SNI, so only the node's own seed takes slotOpts.
            out.push(
              xrayProfile(a, n, s.addr, port, net, sec, s.name || undefined,
                s.name
                  ? {
                      path: slotOpts.path,
                      sni: sec === "tls" ? (s.sni || slotTls.sni || undefined) : undefined,
                      xhttpMode,
                      client: slotTls,
                    }
                  : slotOpts),
            );
          }
        }


      }
    }
  }
  out.push(...customConfigProfilesFor(a));
  return finalizeProfiles(out);
}

export interface CdnEndpointInput {
  id?: string;
  name?: string;
  url?: string;
  host?: string;
  address?: string;
  sni?: string;
  transports?: string[];
  xrayProtocols?: string[];
  xhttpModes?: string[];
  tlsOnly?: boolean;
  nodeIds?: string[];
}

/** CDNs only ever carry WebSocket and xHTTP; any other stored transport is ignored. */
export const CDN_NETS: XrayNet[] = ["ws", "xhttp"];
const NET_TITLE: Record<string, string> = { ws: "WS", xhttp: "xHTTP" };

function isRawIp(v: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(v) || v.includes(":");
}

export function buildCdnProfilesFor(a: Account, cdns: readonly CdnEndpointInput[] | undefined): ConnectionProfile[] {
  if (!cdns?.length) return [];
  if (!["vless", "vmess", "trojan"].includes(a.protocol)) return [];
  // A node without its own VPN domain can still be reached through a CDN
  // whose origin address is set; it is checked per CDN below.
  const nodes = assignedNodesFor(a);
  if (!nodes.length) return [];
  const accountNets = xrayNetsForAccount(a).filter((n) => CDN_NETS.includes(n));
  const tlsPort = (CF_TLS_PORTS as readonly number[]).includes(Number(a.cfTlsPort)) ? Number(a.cfTlsPort) : 443;
  const plainPort = (CF_PLAIN_PORTS as readonly number[]).includes(Number(a.cfNtlsPort)) ? Number(a.cfNtlsPort) : 80;
  const out: ConnectionProfile[] = [];
  for (const cdn of cdns) {
    const dial = (cdn.url || cdn.host || "").trim();
    if (!dial) continue;
    if (cdn.xrayProtocols?.length && !cdn.xrayProtocols.includes(a.protocol)) continue;
    const cdnName = (cdn.name || "CDN").trim();
    const pickedNets = (cdn.transports ?? []).filter((t) => (CDN_NETS as string[]).includes(t));
    const cdnNets: string[] = pickedNets.length ? pickedNets : CDN_NETS;
    const tlsOnly = cdn.tlsOnly !== false;
    for (const n of nodes) {
      if (cdn.nodeIds?.length && !cdn.nodeIds.includes(n.id) && !(n.uuid && cdn.nodeIds.includes(n.uuid))) continue;
      const nodeHost = hostFor(n);
      const configured = (cdn.address || "").trim();
      const origin = configured && !isRawIp(configured) ? configured : nodeHost;
      if (!origin) continue;
      const sni = (cdn.sni || "").trim() || origin;
      const cc = (n.country || "XX").toUpperCase();
      const nodeName = `${flagFor(cc)} ${countryName(cc) || cc}${n.tag ? ` ${n.tag}` : ""}`.trim();
      const nets = accountNets.filter((net) => {
        if (!cdnNets.includes(net)) return false;
        const key = `${a.protocol}-${net}` as XrayTransport;
        if (isTransportHiddenOnNode(a, n.id, key)) return false;
        return scopeAllowsTransport(a, n.id, key);
      });
      for (const net of nets) {
        const modes: Array<string | undefined> =
          net === "xhttp"
            ? (cdn.xhttpModes?.length ? cdn.xhttpModes : accountXhttpModes(a))
            : [undefined];
        for (const mode of modes) {
          const secs: Sec[] = tlsOnly ? ["tls"] : ["ntls"];
          for (const sec of secs) {
            const port = sec === "tls" ? tlsPort : plainPort;
            const parts = [nodeName, a.protocol.toUpperCase(), NET_TITLE[net] ?? net.toUpperCase()];
            if (mode) parts.push(mode);
            parts.push(sec === "tls" ? "TLS" : "NTLS", a.username, `${cdnName} cdn`);
            const label = parts.join(" - ");
            const raw = xrayLink(a, n, dial, port, net, sec, undefined, {
              sni: sec === "tls" ? sni : undefined,
              host: origin,
              xhttpMode: mode,
            });
            const link = withLabel(raw, label);
            out.push({
              id: `cdn-${cdn.id || cdnName}-${n.id}-${net}-${mode || "default"}-${sec}`,
              name: label,
              type: a.protocol,
              params: {},
              uri: link,
              label,
              network: net,
              security: sec === "tls" ? "tls" : "none",
              host: origin,
              port,
              path: pathFor(a.protocol, net, mode),
              mode,
              nodeId: n.id,
              country: n.country,
              link,
              text: link,
              cdn: cdnName,
              address: dial,
              sni: sec === "tls" ? sni : undefined,
            });
          }
        }
      }
    }
  }
  return finalizeProfiles(out);
}

function finalizeProfiles(out: ConnectionProfile[]): ConnectionProfile[] {
  const seenLink = new Set<string>();
  const deduped = out.filter((p) => {
    const key = p.link || `${p.host}|${p.port}|${p.network}|${p.security}|${p.label}`;
    if (seenLink.has(key)) return false;
    seenLink.add(key);
    return true;
  });
  return uniqueLabels(deduped);
}
