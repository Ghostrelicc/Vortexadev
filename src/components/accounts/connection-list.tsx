import { useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { ChevronDown, Cloud, Lock, LockOpen, QrCode, Server } from "lucide-react";
import type { ConnectionProfile } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CopyButton } from "@/components/copy-button";
import { nodeIdentities, type NodeIdentity } from "@/lib/node-provider-display";
import { cn } from "@/lib/utils";
import { countryName, flagFor } from "@/lib/nodes-store";

const NET_LABEL: Record<string, string> = {
  ws: "WebSocket",
  httpupgrade: "HTTPUpgrade",
  xhttp: "xHTTP",
  grpc: "gRPC",
  tcp: "TCP",
  "reality-tcp": "REALITY TCP",
  "reality-xhttp": "REALITY xHTTP",
};

const NET_ORDER = ["ws", "xhttp", "httpupgrade", "grpc", "tcp", "reality-tcp", "reality-xhttp"];

type SecFilter = "all" | "tls" | "none";

function netOf(p: ConnectionProfile): string {
  return String(p.network || "tcp").toLowerCase();
}

function secOf(p: ConnectionProfile): "tls" | "reality" | "none" {
  const s = String(p.security || "").toLowerCase();
  if (s === "reality") return "reality";
  return s === "tls" ? "tls" : "none";
}

function nodeTitle(id: NodeIdentity | null, fallback: string): string {
  const tag = id?.node?.tag || "";
  const base = id?.providerName || id?.countryLabel || tag || id?.nodeId || fallback || "Server";
  return tag && !base.toLowerCase().includes(tag.toLowerCase()) ? `${base} · ${tag}` : base;
}

export function ConnectionList({
  profiles,
  variant = "direct",
  username,
}: {
  profiles: ConnectionProfile[];
  variant?: "direct" | "cdn";
  /** Account name shown as the headline of every config card. */
  username?: string;
}) {
  const [net, setNet] = useState<string>("all");
  const [sec, setSec] = useState<SecFilter>("all");
  const [qr, setQr] = useState<ConnectionProfile | null>(null);

  const nets = useMemo(() => {
    const set = new Set(profiles.map(netOf));
    return NET_ORDER.filter((n) => set.has(n)).concat([...set].filter((n) => !NET_ORDER.includes(n)));
  }, [profiles]);

  const visible = useMemo(
    () =>
      profiles.filter((p) => {
        if (net !== "all" && netOf(p) !== net) return false;
        if (sec === "tls" && secOf(p) === "none") return false;
        if (sec === "none" && secOf(p) !== "none") return false;
        return true;
      }),
    [profiles, net, sec],
  );

  const groups = useMemo(() => {
    const ids = Array.from(new Set(profiles.map((p) => p.nodeId).filter(Boolean)));
    const identities = nodeIdentities(ids);
    const map = new Map<string, { key: string; identity: NodeIdentity | null; host: string; items: ConnectionProfile[] }>();
    for (const p of visible) {
      const key = p.nodeId || p.host || "unknown";
      if (!map.has(key)) map.set(key, { key, identity: identities.get(p.nodeId) ?? null, host: p.host, items: [] });
      map.get(key)!.items.push(p);
    }
    return Array.from(map.values()).sort((a, b) =>
      nodeTitle(a.identity, a.host).localeCompare(nodeTitle(b.identity, b.host)),
    );
  }, [profiles, visible]);

  const hasPlain = profiles.some((p) => secOf(p) === "none");
  const hasTls = profiles.some((p) => secOf(p) !== "none");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/20 p-2">
        <FilterChip active={net === "all"} onClick={() => setNet("all")}>
          All · {profiles.length}
        </FilterChip>
        {nets.map((n) => (
          <FilterChip key={n} active={net === n} onClick={() => setNet(n)}>
            {NET_LABEL[n] ?? n.toUpperCase()} · {profiles.filter((p) => netOf(p) === n).length}
          </FilterChip>
        ))}
        {hasTls && hasPlain && (
          <div className="ml-auto flex items-center gap-1 rounded-lg border border-border bg-background/60 p-0.5">
            {(["all", "tls", "none"] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setSec(s)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  sec === s ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {s === "all" ? "Any" : s === "tls" ? "TLS" : "nTLS"}
              </button>
            ))}
          </div>
        )}
      </div>

      {groups.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          No configs match this filter.
        </p>
      ) : (
        groups.map((g) => (
          <NodeSection
            key={g.key}
            identity={g.identity}
            host={g.host}
            items={g.items}
            variant={variant}
            defaultOpen={groups.length <= 2}
            username={username}
            onQr={setQr}
          />
        ))
      )}

      <QrDialog profile={qr} onClose={() => setQr(null)} />
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
        active
          ? "border-primary/60 bg-primary/15 text-primary"
          : "border-border bg-background/60 text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function NodeSection({
  identity,
  host,
  items,
  variant,
  defaultOpen,
  username,
  onQr,
}: {
  identity: NodeIdentity | null;
  host: string;
  items: ConnectionProfile[];
  variant: "direct" | "cdn";
  defaultOpen: boolean;
  username?: string;
  onQr: (p: ConnectionProfile) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const tls = items.filter((p) => secOf(p) !== "none").length;
  const cdns = Array.from(new Set(items.map((p) => (p.cdn || "").trim()).filter(Boolean)));
  const sorted = items
    .slice()
    .sort(
      (a, b) =>
        NET_ORDER.indexOf(netOf(a)) - NET_ORDER.indexOf(netOf(b)) ||
        (secOf(a) === secOf(b) ? 0 : secOf(a) === "none" ? 1 : -1) ||
        a.port - b.port,
    );
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 border-b border-border bg-muted/30 px-4 py-3 text-left transition-colors hover:bg-muted/50"
      >
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-border bg-background text-lg leading-none">
          {identity?.providerLogo ? (
            <img src={identity.providerLogo} alt="" className="h-5 w-5 object-contain" />
          ) : identity?.flag ? (
            identity.flag
          ) : (
            <Server className="h-4 w-4 text-muted-foreground" />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-semibold tracking-tight">{nodeTitle(identity, host)}</span>
            {identity?.city ? <span className="text-xs text-muted-foreground">{identity.city}</span> : null}
            {variant === "cdn" &&
              cdns.map((c) => (
                <Badge key={c} variant="outline" className="gap-1 border-primary/40 text-primary">
                  <Cloud className="h-3 w-3" /> {c}
                </Badge>
              ))}
          </span>
          <span className="mt-0.5 block truncate font-mono text-xs text-muted-foreground">{host}</span>
        </span>
        <span className="hidden shrink-0 text-xs text-muted-foreground sm:block">
          {items.length} config{items.length === 1 ? "" : "s"} · {tls} TLS · {items.length - tls} nTLS
        </span>
        <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <ul className="divide-y divide-border">
          {sorted.map((p) => (
            <ConnectionRow key={p.id || p.link} profile={p} username={username} onQr={() => onQr(p)} />
          ))}
        </ul>
      )}
    </section>
  );
}

function ConnectionRow({ profile, username, onQr }: { profile: ConnectionProfile; username?: string; onQr: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const s = secOf(profile);
  const net = netOf(profile);
  const cdn = (profile.cdn || "").trim();
  const dial = (profile.address || "").trim() || profile.host;
  const showHost = !!profile.host && profile.host !== dial;
  const cc = String(profile.country || "").toUpperCase();
  const flag = cc ? flagFor(cc) : "";
  const country = cc ? countryName(cc) || cc : "";
  const title = (username || profile.username || "").trim() || profile.label;
  return (
    <li className="space-y-3 px-4 py-3.5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="truncate text-subtitle font-semibold tracking-tight" title={profile.label}>
            {title}
          </p>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {country ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground/90">
                {flag ? <span className="text-sm leading-none">{flag}</span> : null}
                {country}
              </span>
            ) : null}
            {cdn ? (
              <span className="inline-flex items-center gap-1 rounded-md border border-primary/40 bg-primary/10 px-1.5 py-0.5 font-medium text-primary">
                <Cloud className="h-3.5 w-3.5" /> {cdn} CDN
              </span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <Badge variant="secondary" className="font-mono text-caption">
              {NET_LABEL[net] ?? net.toUpperCase()}
            </Badge>
            {profile.mode ? (
              <Badge variant="outline" className="font-mono text-caption">
                {profile.mode}
              </Badge>
            ) : null}
            <Badge
              variant="outline"
              className={cn(
                "gap-1 font-mono text-caption",
                s === "none" ? "text-muted-foreground" : "border-success/50 text-success",
              )}
            >
              {s === "none" ? <LockOpen className="h-3 w-3" /> : <Lock className="h-3 w-3" />}
              {net === "zivpn"
                ? `UDP ${profile.portRange || "6000-19999"}`
                : `${s === "reality" ? "REALITY" : s === "tls" ? "TLS" : "nTLS"} :${profile.port}`}
            </Badge>
            {net === "zivpn" && profile.obfs ? (
              <Badge variant="outline" className="font-mono text-caption">
                obfs {profile.obfs}
              </Badge>
            ) : null}
          </div>
          <p className="truncate font-mono text-xs text-muted-foreground">
            {net === "zivpn" ? dial : `${dial}:${profile.port}`}
            {showHost ? <span> · host {profile.host}</span> : null}
            {profile.sni && profile.sni !== profile.host && net !== "zivpn" ? <span> · sni {profile.sni}</span> : null}
            {profile.path ? <span> · {profile.path}</span> : null}
          </p>
        </div>
        {profile.reverseListenPort && (
          <p className="text-xs text-muted-foreground">Node loopback · 127.0.0.1:{profile.reverseListenPort}</p>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          {profile.xrayOutbound && (
            <CopyButton variant="outline" size="sm" className="h-8"
              text={JSON.stringify(profile.xrayClientConfig || profile.xrayOutbound, null, 2)} label={profile.xrayClientConfig ? "Reverse client JSON" : "Xray JSON"} copiedLabel={profile.xrayClientConfig ? "Client configuration copied" : "Outbound copied"} />
          )}
          <Button type="button" variant="outline" size="sm" className="h-8 gap-1" onClick={onQr} disabled={!profile.link}>
            <QrCode className="h-3.5 w-3.5" /> QR
          </Button>
          {profile.link && <CopyButton variant="default" size="sm" className="h-8" text={profile.link} />}
        </div>
      </div>
      {profile.link ? (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          title={expanded ? "Collapse" : "Show the full connection string"}
          className={cn(
            "block w-full rounded-lg border border-border bg-muted/30 px-3 py-2 text-left font-mono text-caption leading-relaxed text-muted-foreground transition-colors hover:bg-muted/50",
            expanded ? "break-all" : "truncate",
          )}
        >
          {profile.link}
        </button>
      ) : null}
    </li>
  );
}

function QrDialog({ profile, onClose }: { profile: ConnectionProfile | null; onClose: () => void }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    setSrc("");
    if (!profile?.link) return;
    let alive = true;
    QRCode.toDataURL(profile.link, { margin: 1, width: 320, errorCorrectionLevel: "M" })
      .then((u) => alive && setSrc(u))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [profile?.link]);
  return (
    <Dialog open={!!profile} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="truncate text-sm">{profile?.label}</DialogTitle>
        </DialogHeader>
        <div className="grid place-items-center gap-3">
          {src ? (
            <img src={src} alt="Connection QR code" width={260} height={260} className="rounded-lg border border-border bg-background p-2" />
          ) : (
            <div className="h-[260px] w-[260px] animate-pulse rounded-lg bg-muted" />
          )}
          {profile ? <CopyButton variant="outline" size="sm" text={profile.link} label="Copy connection string" /> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
