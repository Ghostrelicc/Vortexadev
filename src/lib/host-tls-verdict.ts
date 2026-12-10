export interface CertProbe {
  reached: boolean;
  authorized: boolean;
  error?: string;
  names: string[];
  validTo?: string;
  issuer?: string;
}

const clean = (v: string) => v.trim().toLowerCase().replace(/\.$/, "");

export function certCoversHost(names: readonly string[], host: string): boolean {
  const h = clean(host);
  return names.some((raw) => {
    const n = clean(raw);
    if (n === h) return true;
    if (!n.startsWith("*.")) return false;
    const rest = n.slice(2);
    return h.endsWith(`.${rest}`) && h.slice(0, -rest.length - 1).indexOf(".") === -1;
  });
}

export function sanNames(subjectAltName: string | undefined, commonName?: string): string[] {
  const names = (subjectAltName ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p.startsWith("DNS:"))
    .map((p) => p.slice(4));
  if (!names.length && commonName) names.push(commonName);
  return names;
}

export function dnsMatchesNode(resolvedIps: readonly string[], nodeIps: readonly string[], proxied: boolean) {
  const wanted = nodeIps.map((ip) => ip.trim()).filter(Boolean);
  if (!resolvedIps.length) return { ok: false, detail: "does not resolve — add a DNS A record pointing to the node" };
  if (proxied) return { ok: true, detail: "proxied through a CDN — origin IP is hidden, which is expected" };
  if (!wanted.length) return { ok: true, detail: `resolves to ${resolvedIps.join(", ")}` };
  if (resolvedIps.some((ip) => wanted.includes(ip.trim()))) return { ok: true, detail: `resolves to ${resolvedIps.join(", ")} · matches the node` };
  return { ok: false, detail: `resolves to ${resolvedIps.join(", ")}, not this node (${wanted.join(", ")})` };
}

/** Days of validity a certificate must still have to be reused instead of re-issued. */
export const REUSE_MIN_DAYS = 10;

/**
 * True when the certificate the NODE itself serves for `host` (probed at the
 * node IP with SNI = host) is trusted, covers the host — and, when a wildcard
 * was requested, is that wildcard — and is not about to expire. Then adding the
 * domain reuses it instead of issuing a new one.
 */
export function canReuseNodeCert(
  probe: CertProbe | undefined,
  host: string,
  opts: { wildcardRoot?: string; now?: number } = {},
): boolean {
  if (!probe?.reached || !probe.authorized) return false;
  if (!certCoversHost(probe.names, host)) return false;
  if (opts.wildcardRoot) {
    const want = `*.${clean(opts.wildcardRoot)}`;
    if (!probe.names.some((n) => clean(n) === want)) return false;
  }
  if (probe.validTo) {
    const until = Date.parse(probe.validTo);
    const now = opts.now ?? Date.now();
    if (Number.isFinite(until) && until - now < REUSE_MIN_DAYS * 86_400_000) return false;
  }
  return true;
}

export function hostTlsVerdict(input: { host: string; resolvedIps: string[]; nodeIps: string[]; proxied: boolean; cert: CertProbe }) {
  const dns = dnsMatchesNode(input.resolvedIps, input.nodeIps, input.proxied);
  const { cert } = input;
  let tlsOk = false;
  let tlsDetail: string;
  if (!cert.reached) tlsDetail = `TLS handshake failed: ${cert.error || "unreachable on port 443"}`;
  else if (!certCoversHost(cert.names, input.host)) tlsDetail = `certificate is for ${cert.names.join(", ") || "another name"}, not ${input.host}`;
  else if (!cert.authorized) tlsDetail = `certificate is not trusted: ${cert.error || "invalid chain"}`;
  else {
    tlsOk = true;
    tlsDetail = `valid certificate${cert.issuer ? ` from ${cert.issuer}` : ""}${cert.validTo ? ` until ${new Date(cert.validTo).toISOString().slice(0, 10)}` : ""}`;
  }
  return { ok: dns.ok && tlsOk, tlsOk, servedByNode: dns.ok, detail: `${dns.detail} · ${tlsDetail}` };
}
