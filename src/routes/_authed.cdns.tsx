import { CountryFlag } from "@/components/ui/country-flag";
import { createFileRoute, Link } from "@tanstack/react-router";
import { accountsForCdn } from "@/lib/cdn-assignments";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, Suspense } from "react";
import { optimisticRemove, pauseQueries } from "@/lib/optimistic-cache";

import { Cloud, Plus, Save, Trash2, X, ShieldCheck, Lock, Unlock, Info, Server, Terminal, Users as UsersIcon, Globe2, AlertTriangle, RefreshCw } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { ProtocolBadge } from "@/components/ui/protocol-badge";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";

import { api, type Cdn, type CdnTransport, type CdnXrayProto } from "@/lib/api";
import { listNodes } from "@/lib/nodes-store";
import { toast } from "@/lib/toast";
import { CdnsSkeleton } from "@/components/skeletons";
import { runNodePathAudit, cdnModeDrift, type PathAudit } from "@/lib/node-path-audit";
import { PageBody, PageHeader } from "@/components/patterns/page";
import { CardHeaderRow } from "@/components/patterns/card-header";
import { EmptyState } from "@/components/patterns/empty-state";


export const Route = createFileRoute("/_authed/cdns")({
  head: () => ({ meta: [
{ title: "CDN endpoints — ReignovaX VPN" },
{ name: "description", content: "Manage ReignovaX VPN CDN connection endpoints." },
{ property: "og:title", content: "CDN endpoints — ReignovaX VPN" },
{ property: "og:description", content: "Manage ReignovaX VPN CDN connection endpoints." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
] }),
  component: CdnsPage,
});


type Group = "xray" | "ssh";

const EMPTY: Partial<Cdn> = {
  name: "",
  url: "",
  address: "",
  sni: "",
  protocols: ["xray"],
  // CDN edges only ever carry WebSocket and xHTTP (auto) here.
  transports: ["ws", "xhttp"],
  xrayProtocols: ["vless", "vmess", "trojan"],
  xhttpModes: ["auto"],
  accountIds: [],
  nodeIds: [],
  tlsOnly: true,
};


const TRANSPORT_OPTIONS: { id: CdnTransport; label: string; hint: string }[] = [
  { id: "ws",    label: "WebSocket", hint: "Most common" },
  { id: "xhttp", label: "xHTTP",     hint: "auto mode only" },
];
const XRAY_PROTO_OPTIONS: { id: CdnXrayProto; label: string }[] = [
  { id: "vless",  label: "VLESS" },
  { id: "vmess",  label: "VMess" },
  { id: "trojan", label: "Trojan" },
];

/** CDN edges only carry WS + xHTTP(auto); strip anything else before saving. */
function normalizeCdn(c: Partial<Cdn>): Partial<Cdn> {
  if ((c.protocols ?? []).includes("ssh")) return c;
  const transports = (c.transports ?? []).filter((t) => t === "ws" || t === "xhttp") as CdnTransport[];
  return {
    ...c,
    transports: transports.length ? transports : (["ws", "xhttp"] as CdnTransport[]),
    xhttpModes: ["auto"],
  };
}

function CdnsPage() {
  const qc = useQueryClient();
  const { data: cdns = [] } = useQuery({ queryKey: ["cdns"], queryFn: () => api.cdns.list(), placeholderData: (prev) => prev });
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: () => api.settings.get(), placeholderData: (prev) => prev });
  const { data: accounts = [] } = useQuery({ queryKey: ["accounts"], queryFn: () => api.accounts.list(), placeholderData: (prev) => prev });
  const nodes = useMemo(() => listNodes(), []);

  // Origin health: a CDN may only advertise an xHTTP mode when the node behind
  // it really serves that mode's paths. Otherwise the panel hands a client a
  // profile the edge cannot forward and the handshake fails.
  const [audits, setAudits] = useState<Record<string, PathAudit | undefined>>({});
  const [auditing, setAuditing] = useState(false);
  const verifyOrigins = async () => {
    setAuditing(true);
    try {
      const next: Record<string, PathAudit | undefined> = {};
      await Promise.all(
        nodes.map(async (n) => {
          try { next[n.id] = await runNodePathAudit(n); } catch { /* leave unknown */ }
        }),
      );
      setAudits(next);
      const broken = Object.values(next).filter((a) => a && !a.error && !a.ok).length;
      toast[broken ? "warning" : "success"](
        broken ? `${broken} node${broken > 1 ? "s" : ""} not serving every path` : "All origins serve every path",
      );
    } finally {
      setAuditing(false);
    }
  };

  const isWildcard = settings?.tlsMode === "wildcard";
  const [edit, setEdit] = useState<Partial<Cdn> | null>(null);

  const save = useMutation({
    mutationFn: (c: Partial<Cdn>) => api.cdns.save(c),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["cdns"] }); toast.success("Saved", { important: true }); setEdit(null); },
    onError: (e: any) => toast.error(e.message ?? "Save failed"),
  });
  const remove = useMutation({
    onMutate: async (id: string) => {
      await pauseQueries(qc, ["cdns"]);
      return { rollback: optimisticRemove(qc, ["cdns"], id) };
    },
    onError: (e: Error, _v, ctx) => { ctx?.rollback?.(); toast.error(e?.message || "Action failed"); },
    mutationFn: (id: string) => api.cdns.remove(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["cdns"] }); toast.success("Deleted", { important: true }); },
  });

  // Derive the current group (single-select). Default xray.
  const group: Group = useMemo(() => {
    const p = edit?.protocols?.[0];
    return p === "ssh" ? "ssh" : "xray";
  }, [edit]);

  const setGroup = (g: Group) => {
    if (!edit) return;
    if (g === "ssh") {
      setEdit({ ...edit, protocols: ["ssh"], transports: [], xrayProtocols: [], tlsOnly: true, sni: "" });
    } else {
      setEdit({
        ...edit,
        protocols: ["xray"],
        transports: edit.transports?.length ? edit.transports : ["ws", "xhttp"],
        xrayProtocols: edit.xrayProtocols?.length ? edit.xrayProtocols : ["vless", "vmess", "trojan"],
        tlsOnly: isWildcard ? edit.tlsOnly !== false : false,
      });
    }
  };

  const toggleIn = <T extends string>(arr: T[] | undefined, v: T, on: boolean | "indeterminate"): T[] => {
    const set = new Set(arr ?? []);
    if (on) set.add(v); else set.delete(v);
    return Array.from(set);
  };

  const tlsOn = edit?.tlsOnly !== false;
  const canUseTls = isWildcard; // TLS+CDN only meaningful with a wildcard cert

  return (
    <PageBody>
      <PageHeader
        icon={Cloud}
        title="CDN endpoints"
        description="Route SSH or Xray traffic through a CDN edge."
        actions={
          <Button onClick={() => setEdit({ ...EMPTY, tlsOnly: isWildcard, nodeIds: nodes.map((n) => n.id) })}>
            <Plus className="mr-1 h-4 w-4" /> Add CDN
          </Button>
        }
      />

      {edit && (
        <Card className="p-4">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-sm font-medium">{edit.id ? "Edit CDN" : "New CDN"}</h3>
            <Button variant="ghost" size="icon" onClick={() => setEdit(null)}><X className="h-4 w-4" /></Button>
          </div>

          {/* Protocol group — single choice */}
          <div className="mb-4 grid gap-2 sm:grid-cols-2">
            {([
              { g: "xray", icon: Server,   title: "Xray CDN",  desc: "VLESS · VMess · Trojan over WS/xHTTP" },
              { g: "ssh",  icon: Terminal, title: "SSH CDN",   desc: "SSH-over-WebSocket edge hostname" },
            ] as const).map(({ g, icon: Icon, title, desc }) => {
              const active = group === g;
              return (
                <button
                  type="button"
                  key={g}
                  onClick={() => setGroup(g)}
                  className={cn(
                    "flex items-start gap-3 rounded-lg border p-3 text-left transition",
                    active
                      ? "border-primary bg-primary/5 ring-1 ring-primary/40"
                      : "hover:border-foreground/30 hover:bg-muted/40",
                  )}
                >
                  <div className={cn("mt-0.5 rounded-md p-2", active ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground")}>
                    <Icon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-medium">{title}</div>
                    <div className="text-xs text-muted-foreground">{desc}</div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Core fields */}
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Name" hint={<>Appended to the config name, e.g. <span className="font-mono">username · VLESS · WS - {edit.name || "xyz"} cdn</span>.</>}>
              <Input value={edit.name ?? ""} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="Bunny, GCore, Fastly…" />
            </Field>

            <Field
              label={group === "ssh" ? "CDN hostname" : "CDN host (client dials this)"}
              hint={group === "ssh"
                ? "Edge hostname clients connect to for SSH-over-WS."
                : "The CDN edge hostname — replaces the address in the client config."}
            >
              <Input value={edit.url ?? ""} onChange={(e) => setEdit({ ...edit, url: e.target.value })} placeholder="cdn.example.com" />
            </Field>

            {group === "xray" && (
              <>
                <Field label="Origin address (Host header)" hint="Your real origin domain the CDN forwards to. Also the default SNI.">
                  <Input
                    value={edit.address ?? ""}
                    onChange={(e) => setEdit({ ...edit, address: e.target.value })}
                    placeholder="grvpn.example.com (defaults to panel domain)"
                  />
                </Field>

                {tlsOn && (
                  <Field
                    label="SNI override (optional)"
                    hint="Explicit TLS SNI. Leave empty to use the origin address."
                  >
                    <Input value={edit.sni ?? ""} onChange={(e) => setEdit({ ...edit, sni: e.target.value })} placeholder="empty = use origin address" />
                  </Field>
                )}
              </>
            )}
          </div>

          {group === "xray" && (
            <>
              {/* Security */}
              <div className="mt-4 space-y-2">
                <Label>Security</Label>
                <div className="grid gap-2 sm:grid-cols-2">
                  <SecurityCard
                    active={tlsOn && canUseTls}
                    disabled={!canUseTls}
                    onClick={() => canUseTls && setEdit({ ...edit, tlsOnly: true })}
                    icon={Lock}
                    title="TLS"
                    subtitle="HTTPS · port 443"
                    hint={canUseTls ? "Encrypted — SNI matters" : "Needs a wildcard cert on the origin"}
                  />
                  <SecurityCard
                    active={!tlsOn}
                    onClick={() => setEdit({ ...edit, tlsOnly: false, sni: "" })}
                    icon={Unlock}
                    title="nTLS"
                    subtitle="Plain HTTP · port 80"
                    hint="No TLS — CDN terminates on :80"
                  />
                </div>
                {!canUseTls && (
                  <div className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/5 p-2.5 text-xs text-warning dark:text-warning">
                    <ShieldCheck className="mt-0.5 h-3.5 w-3.5 flex-none" />
                    <span>
                      Panel TLS is <b>single-domain</b>. TLS-over-CDN is disabled — only nTLS (:80) is available until you switch to a wildcard certificate.
                    </span>
                  </div>
                )}
              </div>

              {/* Transports */}
              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label>Allowed transports</Label>
                  <div className="space-y-2 rounded-md border p-3">
                    {TRANSPORT_OPTIONS.map((t) => {
                      const on = (edit.transports ?? []).includes(t.id);
                      return (
                        <label key={t.id} className="flex cursor-pointer items-center justify-between gap-3 text-sm">
                          <div className="flex items-center gap-2">
                            <Checkbox checked={on} onCheckedChange={(v) => setEdit({ ...edit, transports: toggleIn(edit.transports as any, t.id, v) })} />
                            <span className="font-medium">{t.label}</span>
                          </div>
                          <span className="text-xs text-muted-foreground">{t.hint}</span>
                        </label>
                      );
                    })}
                    <p className="text-xs text-muted-foreground">CDNs cannot proxy raw TCP or gRPC — those are hidden.</p>
                  </div>
                </div>

                <div className="space-y-2">
                  <Label>Xray sub-protocols</Label>
                  <div className="space-y-2 rounded-md border p-3">
                    {XRAY_PROTO_OPTIONS.map((p) => {
                      const on = (edit.xrayProtocols ?? []).includes(p.id);
                      return (
                        <label key={p.id} className="flex cursor-pointer items-center gap-2 text-sm">
                          <Checkbox checked={on} onCheckedChange={(v) => setEdit({ ...edit, xrayProtocols: toggleIn(edit.xrayProtocols as any, p.id, v) })} />
                          <span>{p.label}</span>
                        </label>
                      );
                    })}
                    <p className="text-xs text-muted-foreground">Only accounts whose protocol is enabled here will see this CDN.</p>
                  </div>
                </div>
              </div>

              {(edit.transports ?? []).includes("xhttp") && (
                <div className="mt-4 flex items-start gap-2 rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
                  <Info className="mt-0.5 h-3.5 w-3.5 flex-none" />
                  xHTTP over a CDN always uses <span className="font-mono">auto</span> mode — the other modes need a direct origin, so they are not offered here.
                </div>
              )}
            </>
          )}

          {group === "ssh" && (
            <div className="mt-4 flex items-start gap-2 rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
              <Info className="mt-0.5 h-3.5 w-3.5 flex-none" />
              SSH CDN entries appear on the SSH account summary and Telegram messages as an extra hostname. No transport or TLS
              controls — the SSH-over-WS listener uses the panel's own security profile.
            </div>
          )}

          {/* Node scope — which nodes send this CDN to their clients */}
          <div className="mt-4 space-y-2">
            <div className="flex items-center justify-between">
              <Label className="flex items-center gap-1.5"><Globe2 className="h-3.5 w-3.5" /> Attached nodes</Label>
              <div className="flex gap-1 text-xs">
                <button type="button" className="text-primary hover:underline" onClick={() => setEdit({ ...edit, nodeIds: [] })}>All nodes</button>
                <span className="text-muted-foreground">·</span>
                <button type="button" className="text-primary hover:underline" onClick={() => setEdit({ ...edit, nodeIds: nodes.map(n => n.id) })}>Select all</button>
              </div>
            </div>
            <div className="max-h-44 space-y-1 overflow-auto rounded-md border p-2">
              {nodes.length === 0 ? (
                <p className="p-1 text-xs text-muted-foreground">No nodes yet.</p>
              ) : nodes.map((n) => {
                const on = (edit.nodeIds ?? []).includes(n.id);
                const label = (n as any).label || (n as any).name || n.id;
                return (
                  <label key={n.id} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-muted/40">
                    <Checkbox checked={on} onCheckedChange={(v) => setEdit({ ...edit, nodeIds: toggleIn(edit.nodeIds as any, n.id, v) })} />
                    <span className="text-base leading-none"><CountryFlag code={n.country} /></span>
                    <span className="mono text-xs text-muted-foreground">{n.id}</span>
                    <span className="truncate">{label}</span>
                  </label>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">
              {(edit.nodeIds?.length ?? 0) === 0
                ? "Empty = every node routes matching users via this CDN."
                : `Only ${edit.nodeIds!.length} selected node${edit.nodeIds!.length === 1 ? "" : "s"} will offer this CDN to clients.`}
            </p>
          </div>

          {/* Users are attached from the account itself, not from here. */}
          <div className="mt-4 space-y-2">
            {edit.id && (
              <>
                <Label className="flex items-center gap-1.5"><UsersIcon className="h-3.5 w-3.5" /> Assigned users</Label>
                <AssignedUsers users={accountsForCdn(edit as Cdn, accounts)} />
              </>
            )}
            <div className="flex items-start gap-2 rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
              <UsersIcon className="mt-0.5 h-3.5 w-3.5 flex-none" />
              Users are not picked here. Attach this CDN to a user when you create the account or from the user's settings — it then shows up in that user's connection list as its own box.
            </div>
          </div>



          <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setEdit(null)}>Cancel</Button>
            <Button onClick={() => save.mutate(normalizeCdn(edit))} disabled={!edit.name?.trim() || !edit.url?.trim()}>
              <Save className="mr-1 h-4 w-4" /> Save
            </Button>
          </div>
        </Card>
      )}

      <Card className="p-0">
        <CardHeaderRow
          title="Endpoints"
          subtitle={
            <span className="text-caption text-muted-foreground">
              Verify that each edge's origin node actually serves the paths for the xHTTP modes it advertises.
            </span>
          }
          meta={
            <Button variant="outline" size="sm" onClick={verifyOrigins} disabled={auditing}>
              <RefreshCw className={auditing ? "mr-1.5 h-3.5 w-3.5 animate-spin" : "mr-1.5 h-3.5 w-3.5"} />
              {auditing ? "Verifying…" : "Verify origins"}
            </Button>
          }
        />
        {cdns.length === 0 ? (
          <EmptyState inset icon={Cloud} title="No CDN endpoints yet" description="Add one to surface it on user status pages and Telegram messages." />
        ) : (
          <div className="space-y-2 p-4">
            {cdns.map((c) => {
              const g: Group = (c.protocols ?? []).includes("ssh") && !(c.protocols ?? []).includes("xray") ? "ssh" : "xray";
              const picked = (c.transports ?? []).filter((t: string) => t === "ws" || t === "xhttp");
              const transports = picked.length ? picked : (["ws", "xhttp"] as CdnTransport[]);
              const xps = c.xrayProtocols?.length ? c.xrayProtocols : (["vless", "vmess", "trojan"] as CdnXrayProto[]);
              const originIds = (c.nodeIds?.length ? c.nodeIds : nodes.map((n) => n.id)) as string[];
              const assigned = accountsForCdn(c, accounts);
              const drift = (transports as any[]).includes("xhttp")
                ? cdnModeDrift(c.xhttpModes, originIds, audits)
                : [];
              return (
                <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/20 p-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={g === "xray" ? "default" : "outline"} className="mono">
                        {g === "xray" ? <Server className="mr-1 h-3 w-3" /> : <Terminal className="mr-1 h-3 w-3" />}
                        {g}
                      </Badge>
                      <span className="font-medium">{c.name}</span>
                      <span className="font-mono text-xs text-muted-foreground break-all">{c.url}</span>
                      {g === "xray" && (c.tlsOnly !== false
                        ? <Badge variant="secondary"><Lock className="mr-1 h-3 w-3" /> TLS :443</Badge>
                        : <Badge variant="outline"><Unlock className="mr-1 h-3 w-3" /> nTLS :80</Badge>)}
                    </div>
                    {g === "xray" && (
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        {(transports as any[]).map((t: any) => (
                          <Badge key={t} variant="secondary">{t.toUpperCase()}</Badge>
                        ))}
                        {(xps as any[]).map((p: any) => (
                          <Badge key={p} variant="outline" className="mono">{p}</Badge>

                        ))}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <Badge>
                        <UsersIcon className="mr-1 h-3 w-3" />
                        {assigned.length
                          ? `${assigned.length} user${assigned.length > 1 ? "s" : ""} assigned`
                          : "No users assigned"}
                      </Badge>
                      <Badge variant="outline">
                        <Globe2 className="mr-1 h-3 w-3" />
                        {(c.nodeIds?.length ?? 0)
                          ? `${c.nodeIds!.length} node${c.nodeIds!.length > 1 ? "s" : ""}`
                          : "All nodes"}
                      </Badge>
                      {drift.length > 0 && (
                        <Badge variant="outline" className="border-warning/30 text-warning">
                          <AlertTriangle className="mr-1 h-3 w-3" />
                          {[...new Set(drift.map((d) => d.mode))].join(", ")} not live on{" "}
                          {[...new Set(drift.map((d) => d.nodeId))].join(", ")}
                        </Badge>
                      )}
                      {c.address && <span>Origin <span className="font-mono">{c.address}</span></span>}
                      {c.sni && <span>· SNI <span className="font-mono">{c.sni}</span></span>}
                    </div>
                    {assigned.length > 0 && <AssignedUsers users={assigned} compact />}

                  </div>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" onClick={() => setEdit(c)}>Edit</Button>
                    <Button variant="destructive" size="sm" onClick={() => confirm("Delete CDN?") && remove.mutate(c.id)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </PageBody>
  );
}

function AssignedUsers({
  users, compact,
}: {
  users: { id: string; username: string; protocol?: string }[];
  compact?: boolean;
}) {
  const [showAll, setShowAll] = useState(false);
  const limit = 12;
  if (users.length === 0) {
    return <p className="text-xs text-muted-foreground">No users have this CDN yet.</p>;
  }
  const shown = showAll ? users : users.slice(0, limit);
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", !compact && "rounded-md border p-2")}>
      {shown.map((u) => (
        <Link
          key={u.id}
          to="/accounts/$id"
          params={{ id: u.id }}
          className="inline-flex items-center gap-1 rounded-md border bg-background px-2 py-0.5 text-xs hover:border-primary hover:text-primary"
        >
          <span className="font-medium">{u.username}</span>
          {u.protocol && <ProtocolBadge protocol={u.protocol} size="xs" />}
        </Link>
      ))}
      {users.length > limit && (
        <button type="button" className="text-xs text-primary hover:underline" onClick={() => setShowAll((v) => !v)}>
          {showAll ? "Show less" : `+${users.length - limit} more`}
        </button>
      )}
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function SecurityCard({
  active, disabled, onClick, icon: Icon, title, subtitle, hint,
}: {
  active: boolean; disabled?: boolean; onClick: () => void;
  icon: any; title: string; subtitle: string; hint: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex items-start gap-3 rounded-md border p-3 text-left transition",
        active ? "border-primary bg-primary/5 ring-1 ring-primary/40" : "hover:border-foreground/30 hover:bg-muted/40",
        disabled && "cursor-not-allowed opacity-50 hover:border-border hover:bg-transparent",
      )}
    >
      <div className={cn("mt-0.5 rounded-md p-2", active ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground")}>
        <Icon className="h-4 w-4" />
      </div>
      <div className="min-w-0">
        <div className="text-sm font-medium">{title} <span className="text-xs font-normal text-muted-foreground">· {subtitle}</span></div>
        <div className="text-xs text-muted-foreground">{hint}</div>
      </div>
    </button>
  );
}
