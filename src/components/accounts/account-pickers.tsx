import { newAccountCdn } from "@/lib/cdn-delivery";
import { useQuery } from "@tanstack/react-query";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { api, type Account } from "@/lib/api";

export type ActivationTag = { label: string; title: string; cls: string };

export function activationTag(a: Account): ActivationTag | null {
  if (a.acquisitionSource === "giveaway")
    return { label: "Giveaway", title: "Awarded in a Telegram giveaway", cls: "border-warning/40 bg-warning/10 text-warning" };
  if (a.trial || a.status === "trial")
    return {
      label: "Trial",
      title: "Free trial account",
      cls: "border-primary/40 bg-primary/10 text-primary",
    };
  return null;
}

export function CdnAccessPicker({
  group,
  xrayProtos,
  value,
  cdnOnly,
  onChange,
  onCdnOnly,
  forNewAccount = false,
}: {
  group: "ssh" | "xray";
  xrayProtos?: ("vless" | "vmess" | "trojan")[];
  value: string[];
  cdnOnly: boolean;
  onChange: (ids: string[]) => void;
  forNewAccount?: boolean;
  onCdnOnly?: (v: boolean) => void;
}) {
  const { data: cdns = [] } = useQuery({ queryKey: ["cdns"], queryFn: () => api.cdns.list() });
  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: () => api.settings.get(),
  });
  const matches = (cdns ?? []).filter((c) => {
    if (!value.includes(c.id) && (c.enabled === false || (forNewAccount && group === "xray" && cdnOnly && !newAccountCdn(c)))) return false;
    const protos = c.protocols ?? [];
    if (protos.length && !protos.includes(group)) return false;
    if (group === "xray" && (xrayProtos?.length ?? 0) > 0 && (c.xrayProtocols?.length ?? 0) > 0) {
      const overlap = c.xrayProtocols!.some((p: any) => (xrayProtos ?? []).includes(p as any));
      if (!overlap) return false;
    }
    return true;
  });
  const toggle = (id: string, on: boolean | "indeterminate") => {
    const set = new Set(value);
    if (on) set.add(id);
    else set.delete(id);
    const next = Array.from(set);
    onChange(next);
    if (group === "xray" && !next.length && cdnOnly && onCdnOnly) onCdnOnly(false);
  };
  const showCdnOnly = group === "xray" && !!onCdnOnly;
  const wildcardOk = settings?.tlsMode === "wildcard";
  return (
    <div className="md:col-span-2 rounded-xl border border-border/60 bg-muted/20 p-4 space-y-2.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Label className="text-sm font-semibold">CDN endpoints</Label>
          <p className="text-xs text-muted-foreground mt-0.5">
            {cdnOnly ? "Choose where this account will connect." : "Select endpoints to publish CDN links for this account."}
            {!wildcardOk && " The CDN origin needs a certificate that covers its TLS server name."}
          </p>
        </div>
        {showCdnOnly && <label className="inline-flex items-center gap-2 shrink-0 text-xs font-medium cursor-pointer">
          <input
            type="checkbox"
            className="h-4 w-4 rounded"
            disabled={value.length === 0 && !cdnOnly}
            checked={cdnOnly}
            onChange={(e) => onCdnOnly?.(e.target.checked)}
          />
          Publish CDN links only
        </label>}
      </div>
      {matches.length === 0 ? (
        <div className="text-xs text-muted-foreground">
          No CDN endpoints configured for this protocol group yet.
        </div>
      ) : (
        <div className="max-h-40 overflow-y-auto rounded-lg border border-border/60 bg-background/50 p-2 text-sm space-y-1 scrollbar-thin">
          {matches.map((c) => {
            const on = value.includes(c.id);
            return (
              <label
                key={c.id}
                className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 hover:bg-muted/40 transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Checkbox checked={on} onCheckedChange={(v) => toggle(c.id, v)} />
                  <span className="font-medium text-xs">{c.name}</span>
                  <span className="font-mono text-[10px] text-muted-foreground truncate">{c.url}</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {(c.transports?.filter((t: string) => t === "ws" || t === "xhttp").length ? c.transports.filter((t: string) => t === "ws" || t === "xhttp") : ["ws", "xhttp"]).map(
                    (t: any) => (
                      <Badge key={t} variant="secondary" size="xs" className="font-mono text-[9px] font-bold">
                        {t}
                      </Badge>
                    ),
                  )}
                </div>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}

export const CF_TLS_PORT_CHOICES = [443, 2053, 2083, 2087, 2096, 8443] as const;
export const CF_NTLS_PORT_CHOICES = [80, 8080, 8880, 2052, 2082, 2086, 2095] as const;

export function CfPortPicker({
  tlsPort,
  ntlsPort,
  onTlsPort,
  onNtlsPort,
}: {
  tlsPort: number;
  ntlsPort: number;
  onTlsPort: (p: number) => void;
  onNtlsPort: (p: number) => void;
}) {
  return (
    <div className="md:col-span-2 rounded-xl border border-border/60 bg-muted/20 p-4 space-y-3">
      <div className="min-w-0">
        <Label className="text-sm font-semibold">Cloudflare Ingress Ports</Label>
        <p className="text-xs text-muted-foreground mt-0.5">
          Pick the TLS and nTLS port emitted in this user's import link.
        </p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="space-y-1.5">
          <span className="text-[10px] font-medium text-muted-foreground">
            TLS port
          </span>
          <select
            value={tlsPort || 0}
            onChange={(e) => onTlsPort(+e.target.value)}
            className="w-full rounded-lg border border-border/60 bg-background px-3 py-2 text-xs font-mono font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value={0}>All CF TLS Ports</option>
            {CF_TLS_PORT_CHOICES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1.5">
          <span className="text-[10px] font-medium text-muted-foreground">
            nTLS port
          </span>
          <select
            value={ntlsPort || 0}
            onChange={(e) => onNtlsPort(+e.target.value)}
            className="w-full rounded-lg border border-border/60 bg-background px-3 py-2 text-xs font-mono font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value={0}>All CF Plain Ports</option>
            {CF_NTLS_PORT_CHOICES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}
