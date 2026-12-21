import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SectionCard } from "@/components/patterns/section-card";
import { req } from "@/lib/api";
import { effectiveSni } from "@/lib/node-configs";
import { listNodeConfigs, useNodeConfigsVersion } from "@/lib/node-configs-store";
import { getProtoRoots, getSlotDomains, getSlotOptsMap } from "@/lib/node-proto-roots-store";
import { hostUsages } from "@/lib/node-host-entries-store";
import type { NodeRow } from "@/lib/nodes-store";

type Certificate = { domains: string[]; expiresAt: number; installedAt: number };
type CertificateHealth = { certificates: Certificate[]; renewal: { ok: boolean; at: number; domains: string[] } | null };
const DAY_MS = 86_400_000;

function covers(pattern: string, hostname: string) {
  const name = hostname.toLowerCase().trim();
  return pattern === name || (pattern.startsWith("*.") && name.endsWith(pattern.slice(1)) &&
    name.split(".").length === pattern.split(".").length);
}

export function CertificateHealthCard({ node, rootDomain }: { node: NodeRow; rootDomain: string }) {
  useNodeConfigsVersion();
  const id = node.isMaster ? "local-01" : node.id;
  const status = useQuery({
    queryKey: ["certificate-health", id],
    queryFn: () => req<CertificateHealth | null>(`/certificates/health?node=${encodeURIComponent(id)}`),
    refetchInterval: 60_000,
  });
  const configs = listNodeConfigs(node.id, node.uuid).filter((profile) => profile.security === "tls" && profile.enabled);
  const roots = getProtoRoots(node.id);
  const addresses = getSlotDomains(node.id);
  const slotOptions = getSlotOptsMap(node.id);
  const certificates = status.data?.certificates ?? [];
  const attempt = status.data?.renewal;
  const recovered = attempt && !attempt.ok && attempt.domains.length > 0 && attempt.domains.every((domain) =>
    certificates.some((cert) => cert.installedAt > attempt.at && cert.domains.includes(domain)));
  return <SectionCard icon={ShieldCheck} title="Certificate health" meta={
    <Button size="sm" variant="outline" onClick={() => void status.refetch()} disabled={status.isFetching}>
      {status.isFetching ? "Refreshing…" : "Refresh"}
    </Button>
  }>
    {status.isError ? <p role="alert" className="text-sm text-destructive">Could not load certificate health.</p> :
      status.isPending ? <p className="text-sm text-muted-foreground">Loading certificate reports…</p> :
        !certificates.length && <p className="text-sm text-muted-foreground">
          {status.data ? "No installed certificate was reported." : "Waiting for this node to report certificate health."}
        </p>}
    {attempt && <div className="flex flex-wrap items-center gap-2 text-sm">
      <Badge variant={attempt.ok || recovered ? "success" : "destructive"}>
        {attempt.ok ? "Renewal succeeded" : recovered ? "New certificate installed" : "Renewal failed"}
      </Badge>
      <span className="text-muted-foreground">Last recorded request {new Date(attempt.at).toLocaleString()}</span>
    </div>}
    {certificates.map((cert) => {
      const remaining = cert.expiresAt - Date.now();
      const days = Math.ceil(remaining / DAY_MS);
      const matches = (domain: string) => cert.domains.some((pattern) => covers(pattern, domain));
      const usages = new Set(configs.filter((profile) => matches(effectiveSni(profile, rootDomain))).map((profile) => profile.name));
      for (const domain of cert.domains) for (const use of hostUsages(node.id, domain, roots, addresses)) {
        if (!use.where.endsWith(" · ntls")) usages.add(use.where);
      }
      for (const [key, opts] of Object.entries(slotOptions)) {
        const [protocol, transport, security, mode] = key.split("|");
        if (security === "tls" && opts.sni && matches(opts.sni)) {
          usages.add([protocol.toUpperCase(), transport, mode, "tls"].filter(Boolean).join(" · "));
        }
      }
      if (matches(rootDomain)) usages.add("Built-in profiles using the node’s VPN domain");
      return <article key={cert.domains.join(",") + cert.expiresAt} className="space-y-2 rounded-lg border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 break-all text-sm font-medium">{cert.domains.join(", ")}</p>
          <Badge variant={remaining <= 3 * DAY_MS ? "destructive" : remaining <= 14 * DAY_MS ? "warning" : "success"}>
            {remaining <= 0 ? "Expired" : days === 1 ? "1 day left" : `${days} days left`}
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          Expires {new Date(cert.expiresAt).toLocaleString()} · Installed {new Date(cert.installedAt).toLocaleString()}
        </p>
        {!!usages.size && <details className="text-sm">
          <summary className="cursor-pointer">Profiles using these hostnames ({usages.size})</summary>
          <ul className="mt-2 space-y-1 break-words text-xs text-muted-foreground">
            {[...usages].map((label) => <li key={label}>{label}</li>)}
          </ul>
          <Link className="mt-2 inline-block text-xs underline" to="/configs" search={{ node: node.id }}>Open profiles</Link>
        </details>}
      </article>;
    })}
  </SectionCard>;
}
