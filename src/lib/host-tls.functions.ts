import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { cdnFromIps, cdnLabel, type CdnVendor } from "@/lib/cdn-detect.server";
import { dnsMatchesNode, hostTlsVerdict, sanNames, type CertProbe } from "@/lib/host-tls-verdict";

export type { CertProbe };

const Input = z.object({
  host: z.string().min(1),
  nodeIps: z.array(z.string()).default([]),
});

export interface HostTlsCheck {
  ok: boolean;
  resolvedIps: string[];
  tlsOk: boolean;
  servedByNode: boolean;
  cdn: CdnVendor;
  detail: string;
  /** What the node itself serves for this name (probed at the node IP with SNI = host). */
  nodeCert?: CertProbe;
}

export interface HostDnsCheck {
  ok: boolean;
  resolvedIps: string[];
  cdn: CdnVendor;
  detail: string;
}

const cleanHost = (h: string) => h.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/:].*$/, "");

async function assertAdmin() {
  const { requireAdmin } = await import("@/lib/panel-security");
  if (requireAdmin(getRequest())) throw new Error("Sign in again to check domains");
}

async function resolveDns(name: string): Promise<string[]> {
  const out = new Set<string>();
  for (const type of ["A", "AAAA"]) {
    try {
      const res = await fetch(
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`,
        { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(6000) },
      );
      if (!res.ok) continue;
      const json = (await res.json()) as { Answer?: Array<{ type: number; data: string }> };
      for (const a of json.Answer ?? []) {
        if (a.type === 1 || a.type === 28) out.add(a.data.trim());
      }
    } catch {
      continue;
    }
  }
  if (!out.size) {
    try {
      const dns = await import("node:dns/promises");
      for (const ip of await dns.resolve4(name)) out.add(ip);
    } catch {
      return [];
    }
  }
  return [...out];
}

async function probeCert(host: string, connectTo: string = host): Promise<CertProbe> {
  const tls = await import("node:tls");
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: CertProbe) => {
      if (done) return;
      done = true;
      try { socket.destroy(); } catch { done = true; }
      resolve(v);
    };
    const socket = tls.connect({ host: connectTo, port: 443, servername: host, rejectUnauthorized: false, ALPNProtocols: ["http/1.1"] }, () => {
      const c = socket.getPeerCertificate();
      const err = socket.authorizationError;
      finish({
        reached: true,
        authorized: socket.authorized,
        error: err ? String(err) : undefined,
        names: sanNames(c?.subjectaltname, typeof c?.subject?.CN === "string" ? c.subject.CN : undefined),
        validTo: c?.valid_to,
        issuer: typeof c?.issuer?.O === "string" ? c.issuer.O : undefined,
      });
    });
    socket.setTimeout(8000, () => finish({ reached: false, authorized: false, names: [], error: "timed out on port 443" }));
    socket.on("error", (e: NodeJS.ErrnoException) => finish({ reached: false, authorized: false, names: [], error: e.code || e.message }));
  });
}

export const checkHostDns = createServerFn({ method: "POST" })
  .inputValidator((data: unknown) => Input.parse(data))
  .handler(async ({ data }): Promise<HostDnsCheck> => {
    await assertAdmin();
    const host = cleanHost(data.host);
    const resolvedIps = await resolveDns(host);
    const cdn = cdnFromIps(resolvedIps);
    const dns = dnsMatchesNode(resolvedIps, data.nodeIps, Boolean(cdn));
    return { ok: dns.ok, resolvedIps, cdn, detail: cdn ? `${dns.detail} (${cdnLabel(cdn)})` : dns.detail };
  });

export const checkHostTls = createServerFn({ method: "POST" })
  .inputValidator((data: unknown) => Input.parse(data))
  .handler(async ({ data }): Promise<HostTlsCheck> => {
    await assertAdmin();
    const host = cleanHost(data.host);
    const resolvedIps = await resolveDns(host);
    const cdn = cdnFromIps(resolvedIps);
    const nodeIp = data.nodeIps.map((ip) => ip.trim()).find(Boolean);
    const [cert, nodeCert] = await Promise.all([
      probeCert(host),
      nodeIp ? probeCert(host, nodeIp) : Promise.resolve(undefined),
    ]);
    const v = hostTlsVerdict({ host, resolvedIps, nodeIps: data.nodeIps, proxied: Boolean(cdn) && cert.reached, cert });
    return { ok: v.ok, resolvedIps, tlsOk: v.tlsOk, servedByNode: v.servedByNode, cdn, detail: v.detail, nodeCert };
  });
