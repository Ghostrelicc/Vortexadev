import { changedConfigFields, newConfigId, normalizeConfig, validateConfig, type NodeConfig } from "./node-configs";
import { listNodeConfigs, ownNodeConfigs, saveNodeConfig } from "./node-configs-store";
import { syncPolicyToNodes, type NodeRow } from "./nodes-store";
import { changedTransportPaths, mergeTransportOverrides } from "./xray-transport-options";
import { listNodeHosts } from "./node-host-entries-store";
import { isPrivateAddress } from "./transport-ports";

const nodeFields = new Set<keyof NodeConfig>([
  "protocol", "transport", "security", "advancedTransport", "address", "host", "headerHost", "sni", "path", "port",
  "enabled", "directFrontend", "allowInsecure", "sockoptAcceptProxyProtocol", "vlessEncryption", "vlessDecryption",
  "tlsCertificatePin", "echMode", "echConfigList", "echServerKey", "realityDest", "realityServerNames",
  "realityDefaultDest", "realityDefaultServerNames", "realityShortIds", "realitySpiderX", "realityMldsaSeed", "realityMldsaVerify",
  "sockoptMode", "sockoptTcpFastOpen", "sockoptTcpNoDelay", "sockoptTcpMptcp", "sockoptTcpCongestion",
  "sockoptTcpKeepAliveIdle", "sockoptTcpKeepAliveInterval", "sockoptTcpWindowClamp", "sockoptTcpUserTimeout",
  "sockoptTcpMaxSeg", "sockoptMark", "sockoptTproxy", "sockoptPenetrate", "sockoptV6Only", "sockoptInterface",
  "sockoptDialerProxy", "sockoptDomainStrategy", "sockoptTrustedXForwardedFor", "sockoptCustom",
  "sniffingMode", "sniffingDestOverride", "sniffingMetadataOnly", "sniffingRouteOnly", "sniffingDomainsExcluded", "sniffingIpsExcluded",
  "allocateStrategy", "allocateRefresh", "allocateConcurrency",
  "tlsMinVersion", "tlsMaxVersion", "tlsCipherSuites", "tlsMasterKeyLog", "tlsCurvePreferences", "tlsDisableSystemRoot",
  "tlsRejectUnknownSni", "tlsSessionResumption", "realityMasterKeyLog", "realityLimitFallbackUpload", "realityLimitFallbackDownload",
  "vlessDisableFlow", "vlessTestseed", "fingerprint", "alpn", "vmessCipher",
]);

export function mergeLinkedProfile(before: NodeConfig, after: NodeConfig, target: NodeConfig, fleet: NodeRow[]): NodeConfig | undefined {
  if (target.protocol !== after.protocol || target.transport !== after.transport || target.security !== after.security) return;
  const changed = changedConfigFields(before, after);
  const fields = changed.filter((field) => !nodeFields.has(field));
  const endpoint = (after.address || "").trim().toLowerCase();
  const localAddress = endpoint && (isPrivateAddress(endpoint) || fleet.some((node) =>
    [node.ip, node.panelDomain, node.vpnDomain, ...listNodeHosts(node.id).map((host) => host.address)]
      .some((host) => host?.trim().toLowerCase() === endpoint)));
  if (changed.includes("address") && !localAddress) fields.push("address");
  const transportPaths = changedTransportPaths(before.advancedTransport, after.advancedTransport).filter((path) =>
    !/\.(?:fallbacks|reverseProxy|downloadSettings|verifyPeerCertByName|finalmask|realitySettings)(?:\.|$)/.test(path));
  if (!fields.length && !transportPaths.length) return;
  const updated = normalizeConfig(target.nodeId, {
    ...target,
    ...Object.fromEntries(fields.map((field) => [field, after[field]])),
    advancedTransport: mergeTransportOverrides(target.advancedTransport, after.advancedTransport, transportPaths),
    updatedAt: Date.now(),
  });
  return updated && changedConfigFields(target, updated).length ? updated : undefined;
}

export function copyForNode(base: NodeConfig, source: NodeRow, target: NodeRow, prev?: NodeConfig): NodeConfig {
  const root = (source.vpnDomain || "").toLowerCase();
  const swap = (v: string) => (v && v === root ? (target.vpnDomain || "").toLowerCase() : v);
  const targetTls = base.security === "tls" ? (target.vpnDomain || "").trim().toLowerCase() : "";
  const { verifyPeerCertByName: _peerName, ...tlsOptions } = (base.advancedTransport?.outbound?.tlsSettings ?? {}) as Record<string, unknown>;
  const outbound = base.advancedTransport?.outbound;
  const { tlsSettings: _tlsSettings, ...otherClientOptions } = outbound ?? {};
  return {
    ...base,
    id: prev?.id ?? newConfigId(),
    nodeId: target.id,
    host: base.security === "tls" ? targetTls : swap(base.host),
    address: base.security === "tls" ? targetTls : swap(base.address),
    sni: base.security === "tls" ? "" : swap(base.sni),
    headerHost: base.security === "tls" ? "" : swap(base.headerHost ?? "") || base.headerHost,
    ...(base.security === "tls" ? {
      tlsCertificatePin: "",
      echMode: "default",
      echConfigList: "",
      echServerKey: "",
      ...(outbound?.tlsSettings ? { advancedTransport: { ...base.advancedTransport,
        outbound: { ...otherClientOptions, ...(Object.keys(tlsOptions).length ? { tlsSettings: tlsOptions } : {}) },
      } } : {}),
    } : {}),
    enabled: prev ? prev.enabled : base.enabled,
    createdAt: prev?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  };
}

export async function syncNodeConfigsToAll(source: NodeRow, fleet: NodeRow[]): Promise<{ pushed: number; skipped: string[] }> {
  const skipped: string[] = [];
  let pushed = 0;
  for (const cfg of ownNodeConfigs(source.id)) {
    const base = cfg.groupId ? cfg : { ...cfg, groupId: newConfigId() };
    if (!cfg.groupId && !(await saveNodeConfig(base))) continue;
    for (const node of fleet) {
      if (node.id === source.id) continue;
      if (cfg.security === "tls" && !node.vpnDomain?.trim()) {
        skipped.push(cfg.name + " → " + node.id + " (no VPN domain)");
        continue;
      }
      const list = listNodeConfigs(node.id, node.uuid);
      const prev = list.find((x) => x.groupId === base.groupId);
      if (prev) continue;
      if (base.vlessDecryption || base.echMode === "node" || base.realityMldsaSeed) {
        skipped.push(cfg.name + " → " + node.id + " (managed keys)");
        continue;
      }
      const copy = copyForNode(base, source, node);
      if (Object.keys(validateConfig(copy, list.filter((x) => x.id !== copy.id))).length) {
        skipped.push(`${cfg.name} → ${node.id}`);
        continue;
      }
      if (await saveNodeConfig(copy)) pushed++;
      else skipped.push(cfg.name + " → " + node.id);
    }
  }
  for (const node of fleet) syncPolicyToNodes(node.id);
  return { pushed, skipped };
}
