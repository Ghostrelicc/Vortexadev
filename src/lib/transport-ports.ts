// Single source of truth for PUBLIC ports and gRPC service names.
//
// Four places have to agree or a client fails at handshake time:
//   1. this module (client links + subscriptions)
//   2. node/agent/services/xray_config.py  (inbounds / raw-TCP front ports)
//   3. node/render-config.sh               (nginx listeners + grpc_pass routes)
//   4. the live node's rendered nginx/xray config
//
// Keep the values here byte-identical with the node-side constants of the same
// name; node/tests/test_xray_config.py and src/lib/__tests__ assert both ends.

/** Cloudflare-proxyable HTTPS/TLS ports. */
export const CF_TLS_PORTS = [443, 2053, 2083, 2087, 2096, 8443] as const;
/** Cloudflare-proxyable plain HTTP ports. */
export const CF_PLAIN_PORTS = [80, 8080, 8880, 2052, 2082, 2086, 2095] as const;

/**
 * Raw TCP has no path and no HTTP framing, so it cannot be reverse-proxied by
 * nginx. On a node, Xray owns the shared Cloudflare ports directly and falls
 * back into nginx for everything that is not a raw VLESS/Trojan handshake —
 * that is what makes TCP work on 443 and 80 side by side with WS/xHTTP/gRPC.
 *
 * VMess has no fallback support in Xray (its handshake is not detectable
 * before decryption), so raw-TCP VMess gets its OWN dedicated public ports.
 */
export const VMESS_TCP_TLS_PORT = 2087;
export const VMESS_TCP_PLAIN_PORT = 2086;

/** Ports reserved for raw-TCP VMess — never used by any other transport. */
const VMESS_TCP_PORTS: readonly number[] = [VMESS_TCP_TLS_PORT, VMESS_TCP_PLAIN_PORT];

/** gRPC serviceName per protocol. Mirrors FRONT_PATHS["gr"] on the node. */
export const GRPC_SERVICES: Record<string, string> = {
  vmess: "cdn",
  // Avoid /api/, which belongs to the panel application on the local node.
  vless: "rpc",
  trojan: "static",
};

export function grpcServiceName(protocol: string): string {
  return GRPC_SERVICES[protocol] ?? `${protocol}-gr`;
}

type Sec = "tls" | "ntls";

/**
 * Every public port a config for `protocol` + `net` may be advertised on.
 *
 * `selected` is the account's cfTlsPort / cfNtlsPort: a concrete port wins,
 * 0/undefined means "all Cloudflare ports of that kind".
 */
export function publicPortsFor(
  protocol: string,
  net: string,
  sec: Sec,
  selected?: number | boolean,
): number[] {
  if (net === "tcp" && sec === "ntls") return [];
  if (net === "reality-tcp" || net === "reality-xhttp") return [443];
  const isVmessTcp = protocol === "vmess" && net === "tcp";
  if (isVmessTcp) {
    // Dedicated port — an explicit CF port cannot be honoured here, because
    // nginx (not Xray) answers on the shared ports for non-fallback protocols.
    return [sec === "tls" ? VMESS_TCP_TLS_PORT : VMESS_TCP_PLAIN_PORT];
  }
  if (net === "tcp") {
    // VLESS/Trojan raw TCP exists on every non-reserved Cloudflare port that
    // Xray fronts directly, except plain :80 (left to nginx). Honour an
    // explicit account choice; the VMess-only ports are excluded. No path.
    const fronts = allCloudflarePorts(sec).filter((p) => p !== 80);
    const want = typeof selected === "number" && selected > 0 ? selected : 0;
    const dflt = sec === "tls" ? 443 : 8080;
    return [want && fronts.includes(want) ? want : dflt];
  }
  const all: number[] = grpcOnly(net)
    ? // gRPC needs HTTP/2; only the TLS listeners negotiate h2 (via ALPN) and
      // only they reach nginx's grpc_pass routes.
      allCloudflarePorts("tls")
    : allCloudflarePorts(sec);
  const want = typeof selected === "number" && selected > 0 ? selected : 0;
  if (want && all.includes(want)) {
    return [want];
  }
  if (want && !grpcOnly(net)) {
    // An explicitly chosen non-CF port is still respected for path transports.
    return [want];
  }

  // No explicit choice: advertise the canonical port for this security mode
  // (443 for TLS, 80 for plain). Every other Cloudflare port is live on the
  // node too — `all` is what validation and the node renderer use — but fanning
  // one account out over 13 ports per transport is unusable in a client app.
  const primary = grpcOnly(net) ? 443 : defaultPortFor(sec);
  return [all.includes(primary) ? primary : all[0] ?? primary];
}

/** gRPC is the only transport restricted to HTTP/2-capable TLS listeners. */
function grpcOnly(net: string): boolean {
  return net === "grpc" || net === "gun";
}


/** Every Cloudflare port the node fronts for `sec` (validation / renderers). */
export function allCloudflarePorts(sec: Sec): number[] {
  return (sec === "tls" ? CF_TLS_PORTS : CF_PLAIN_PORTS).filter(
    (p) => !VMESS_TCP_PORTS.includes(p),
  );
}

/** True when `port` is a Cloudflare-proxyable port for this security mode. */
export function isCloudflarePort(port: number, sec: Sec): boolean {
  return (sec === "tls" ? CF_TLS_PORTS : CF_PLAIN_PORTS).includes(port as never);
}

/** Default port when nothing else is known (legacy callers). */
export function defaultPortFor(sec: Sec): number {
  return sec === "tls" ? 443 : 80;
}

/** True for RFC1918 / loopback / link-local / CGNAT addresses. A node's
 *  private address must never leak into a user-facing config. */
export function isPrivateAddress(value: string): boolean {
  const s = (value || "").trim().toLowerCase();
  if (!s) return false;
  if (s === "localhost" || s.endsWith(".local") || s.endsWith(".internal")) return true;
  // IPv6 loopback / link-local / unique-local
  if (s === "::1" || s.startsWith("fe80:") || /^f[cd][0-9a-f]{2}:/.test(s)) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}
