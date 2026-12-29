import { CountryFlag } from "@/components/ui/country-flag";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import {
  BadgeCheck,
  ChevronDown,
  ClipboardCopy,
  FileKey,
  Globe2,
  Loader2,
  Lock,
  LockOpen,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  ServerCog,
  ShieldAlert,
  ShieldCheck,
  Tag,
  Trash2,
} from "lucide-react";

import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScopeSelector } from "@/components/scope-pills";
import { PageBody, PageHeader } from "@/components/patterns/page";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { api } from "@/lib/api";
import {
  useNodes,
  countryName,
  issueNodeCerts,
  exportNodeCert,
  type NodeRow,
} from "@/lib/nodes-store";
import {
  getProtoRoots,
  getSlotDomain,
  getSlotDomains,
  listTlsDomains,
  resolveSlotDomain,
  setProtoRoot,
  setSlotDomain,
  getOwnSlotOpts,
  setSlotOpts,
  XHTTP_SLOT_MODES,
  type Proto,
  type Transport,
} from "@/lib/node-proto-roots-store";
import {
  listNodeHosts,
  upsertNodeHost,
  deleteNodeHost,
  setNodeHostValidation,
  hostSlotKey,
  type NodeHostEntry,
  type HostSec,
} from "@/lib/node-host-entries-store";
import { checkHostTls, checkHostDns } from "@/lib/host-tls.functions";
import { canReuseNodeCert } from "@/lib/host-tls-verdict";
import { DomainCombobox } from "@/components/domain-combobox";
import { nodeDomainOptions, hostUsages } from "@/lib/node-host-entries-store";
import { CertificateHealthCard } from "@/components/certificate-health-card";

export const Route = createFileRoute("/_authed/hosts")({
  validateSearch: (search: Record<string, unknown>): { node?: string } => ({
    node: typeof search.node === "string" ? search.node : undefined,
  }),
  head: () => ({
    meta: [
      { title: "Hosts — ReignovaX VPN" },
      {
        name: "description",
        content:
          "Manage every host address of a single node, with TLS validation, per-config overrides and certificate export.",
      },
      { property: "og:title", content: "Hosts — ReignovaX VPN" },
      {
        property: "og:description",
        content:
          "Manage every host address of a single node, with TLS validation, per-config overrides and certificate export.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: HostsPage,
});

const TRANSPORT_LABEL: Record<string, string> = {
  tcp: "TCP",
  ws: "WS",
  xhttp: "xHTTP",
  httpupgrade: "HTTPUpgrade",
  grpc: "gRPC",
};
const TRANSPORT_ORDER = ["tcp", "ws", "httpupgrade", "xhttp", "grpc"] as const;
const XHTTP_MODE_LABEL: Record<string, string> = {
  auto: "Auto",
  "packet-up": "Packet Up",
  "stream-up": "Stream Up",
  "stream-one": "Stream One",
};
const PROTO_LABEL: Record<string, string> = {
  vless: "VLESS",
  vmess: "VMess",
  trojan: "Trojan",
};
const PROTO_TONE: Record<string, string> = {
  vless: "bg-primary/8 border-primary/30",
  vmess: "bg-primary/8 border-primary/30",
  trojan: "bg-success/8 border-success/30",
};
/** TLS and NTLS must never read as the same card. */
const SEC_TONE: Record<string, string> = {
  tls: "border-success/40 bg-success/[0.06] hover:border-success/70",
  ntls: "border-warning/35 bg-warning/[0.05] hover:border-warning/60",
};
const SEC_CHIP: Record<string, string> = {
  tls: "bg-success/15 text-success border-success/40",
  ntls: "bg-warning/15 text-warning border-warning/40",
};

interface Slot {
  proto: string;
  transport: string;
  sec: HostSec;
  /** xHTTP only — each mode is configured separately. */
  mode?: string;
  key: string;
}

/** "WS - TLS" style config name — never the bare transport id. */
function slotName(s: Slot) {
  const t = TRANSPORT_LABEL[s.transport] ?? s.transport.toUpperCase();
  return `${t}${s.mode ? ` (${XHTTP_MODE_LABEL[s.mode] ?? s.mode})` : ""} - ${s.sec.toUpperCase()}`;
}

/** Full Xray host matrix: every protocol × transport, each split TLS / NTLS. */
const DEFAULT_COMBOS = ["vless", "vmess", "trojan"].flatMap((p) =>
  TRANSPORT_ORDER.map((t) => `${p}-${t}`),
);

function matrixSlots(proto: string): Slot[] {
  const out: Slot[] = [];
  for (const transport of TRANSPORT_ORDER) {
    const modes = transport === "xhttp" ? XHTTP_SLOT_MODES : [undefined];
    for (const mode of modes) {
      for (const sec of ["tls", "ntls"] as HostSec[]) {
        out.push({
          proto,
          transport,
          sec,
          mode,
          key: `${hostSlotKey(proto, transport, sec)}${mode ? `|${mode}` : ""}`,
        });
      }
    }
  }
  return out;
}

function nodeAddresses(node: NodeRow): string[] {
  return [node.ip].map((v) => (v || "").trim()).filter(Boolean);
}

function parseTags(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[\s,]+/)
        .map((t) => t.trim().replace(/^#/, "").toLowerCase())
        .filter(Boolean),
    ),
  ];
}

/** The panel box (master, or `local-01` after auto-demotion) keeps its domains
 *  in panel settings, not on the node row — reading only the row is what made
 *  the local node show "not set" after the admin filled the domains in. */
function isPanelBox(node: NodeRow) {
  return !!node.isMaster || node.id === "local-01";
}

function HostsPage() {
  const nodes = useNodes();
  const { node: requestedNode } = Route.useSearch();
  const navigate = useNavigate({ from: "/hosts" });
  const nodeId = nodes.find((row) => row.id === requestedNode || row.uuid === requestedNode ||
    requestedNode === "local-01" && row.isMaster)?.id ?? nodes[0]?.id ?? "";
  const node = nodes.find((n) => n.id === nodeId);
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const [adding, setAdding] = useState(false);
  const [tagFilter, setTagFilter] = useState<string>("");

  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: () => api.settings.get(),
    enabled: !!node && isPanelBox(node),
  });

  const rootDomain = useMemo(() => {
    if (!node) return "";
    const own = (node.vpnDomain || "").trim();
    if (own) return own;
    if (isPanelBox(node) && settings) {
      return (settings.vpnDomain || "").trim();
    }
    return "";
  }, [node, settings]);

  const hosts = useMemo(() => (node ? listNodeHosts(node.id) : []), [node, version]);
  /** Every real domain this node serves: the root/TLS domains configured for
   *  the node plus each host entry's own address. Used so the card can never
   *  claim "0" or "not set" while valid domains exist. */
  const domains = useMemo(() => {
    if (!node) return [] as string[];
    const set = new Set<string>();
    for (const d of listTlsDomains(node.id, rootDomain)) set.add(d);
    for (const h of hosts) {
      const a = (h.address || "").trim().toLowerCase();
      if (a && a.includes(".") && !/^\d+\.\d+\.\d+\.\d+$/.test(a)) set.add(a);
    }
    return [...set].sort();
  }, [node, rootDomain, hosts]);
  const allTags = useMemo(() => [...new Set(hosts.flatMap((h) => h.tags ?? []))].sort(), [hosts]);
  const visible = useMemo(
    () => (tagFilter ? hosts.filter((h) => (h.tags ?? []).includes(tagFilter)) : hosts),
    [hosts, tagFilter],
  );

  return (
    <PageBody>
      <PageHeader
        icon={ServerCog}
        title="Hosts"
        description="TLS domains and per-protocol host overrides, per node."
        actions={
          <Button disabled={!node} onClick={() => setAdding(true)} className="gap-1">
            <Plus className="h-4 w-4" /> Add domain
          </Button>
        }
      />

      <ScopeSelector
        nodes={nodes}
        scope={nodeId}
        onScope={(v) => {
          void navigate({ search: { node: v }, replace: true });
          setTagFilter("");
          bump();
        }}
        includeGlobal={false}
        title="Node scope"
        hasOverride={(id) => listNodeHosts(id).length > 0}
      />

      {!node && (
        <Card className="p-6 text-sm text-muted-foreground">No nodes yet — add a node first.</Card>
      )}

      {node && (
        <>
          <RootDomainCard node={node} rootDomain={rootDomain} domains={domains} />
          <CertificateHealthCard node={node} rootDomain={rootDomain} />
          <details className="rounded-xl border border-border/70 bg-card/60 p-4">
            <summary className="cursor-pointer text-sm font-medium">Advanced host overrides</summary>
            <div className="mt-4"><XrayHostMatrix node={node} rootDomain={rootDomain} onChange={bump} /></div>
          </details>

          {allTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Tag className="w-3.5 h-3.5 text-muted-foreground" />
              <Badge
                variant={tagFilter ? "outline" : "default"}
                className="cursor-pointer"
                onClick={() => setTagFilter("")}
              >
                all
              </Badge>
              {allTags.map((t) => (
                <Badge
                  key={t}
                  variant={tagFilter === t ? "default" : "outline"}
                  className="cursor-pointer font-mono"
                  onClick={() => setTagFilter(tagFilter === t ? "" : t)}
                >
                  #{t}
                </Badge>
              ))}
            </div>
          )}

          {visible.length === 0 && hosts.length > 0 && (
            <Card className="p-8 text-center text-sm text-muted-foreground border-dashed">
              {hosts.length === 0 ? (
                <>
                  No domains on{" "}
                  <span className="font-medium text-foreground">{node.tag || node.id}</span> yet.
                </>
              ) : (
                <>
                  No host matches <span className="font-mono">#{tagFilter}</span>.
                </>
              )}
            </Card>
          )}

          <div className="space-y-4">
            {visible.map((h) => (
              <HostCard key={h.id} node={node} host={h} onChange={bump} />
            ))}
          </div>
        </>
      )}

      {node && adding && (
        <AddHostDialog
          node={node}
          rootDomain={rootDomain}
          onClose={() => setAdding(false)}
          onSaved={bump}
        />
      )}
    </PageBody>
  );
}

/* ------------------------------ root domain ----------------------------- */

function RootDomainCard({
  node,
  rootDomain,
  domains,
}: {
  node: NodeRow;
  rootDomain: string;
  domains: string[];
}) {
  const [cert, setCert] = useState<{ chain: string; issuedAt?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  // Several domains can be configured for one node, and picking one for the
  // admin would show the wrong host. Ask instead — default to the root domain
  // when it is one of them, otherwise leave the choice empty until made.
  const [selected, setSelected] = useState<string>(() => {
    const root = (rootDomain || "").trim().toLowerCase();
    if (root && domains.includes(root)) return root;
    return domains.length === 1 ? domains[0]! : "";
  });
  const multi = domains.length > 1;
  const shown = multi ? selected : (domains[0] ?? rootDomain);

  const show = async () => {
    setBusy(true);
    const res = await exportNodeCert(node);
    setBusy(false);
    if (!res.ok) {
      toast.error(res.detail || "Could not read the certificate");
      return;
    }
    setCert({ chain: res.fullchain, issuedAt: res.issuedAt });
  };

  return (
    <Card className="p-4 bg-card/60 backdrop-blur border-border/60">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-2xl"><CountryFlag code={node.country} /></span>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-muted-foreground">
            Server TLS domain
          </div>
          {multi ? (
            <Select value={selected} onValueChange={setSelected}>
              <SelectTrigger className="mt-1 h-8 font-mono text-sm">
                <SelectValue placeholder={`Select one of ${domains.length} domains…`} />
              </SelectTrigger>
              <SelectContent>
                {domains.map((d) => (
                  <SelectItem key={d} value={d} className="font-mono">
                    {d}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <div className="font-mono text-sm truncate">{shown || "not set"}</div>
          )}
        </div>
        <Badge variant="outline" className="gap-1">
          <Lock className="w-3 h-3" /> root domain
        </Badge>
        <Badge variant="outline" className="font-mono">
          {node.ip || "no ip"}
        </Badge>
        <Badge variant="outline">
          {domains.length} domain{domains.length === 1 ? "" : "s"}
        </Badge>
        <Button
          size="sm"
          variant="outline"
          className="gap-1"
          onClick={show}
          disabled={busy || !!node.isMaster}
        >
          {busy ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <FileKey className="w-3.5 h-3.5" />
          )}
          Show certificate
        </Button>
      </div>
      {cert && (
        <CertDialog chain={cert.chain} issuedAt={cert.issuedAt} onClose={() => setCert(null)} />
      )}
    </Card>
  );
}

function CertDialog({
  chain,
  issuedAt,
  onClose,
}: {
  chain: string;
  issuedAt?: number;
  onClose: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileKey className="w-4 h-4" /> Public certificate chain
          </DialogTitle>
          <DialogDescription>
            Paste this into your CDN's origin / custom certificate field.
            {issuedAt ? ` Issued ${new Date(issuedAt * 1000).toLocaleString()}.` : ""} The private
            key stays on the node and is never transmitted.
          </DialogDescription>
        </DialogHeader>
        <Textarea readOnly value={chain} className="font-mono text-caption h-72" />
        <DialogFooter>
          <Button
            variant="outline"
            className="gap-1"
            onClick={() => {
              navigator.clipboard?.writeText(chain);
              toast.success("Certificate copied", { important: true });
            }}
          >
            <ClipboardCopy className="w-4 h-4" /> Copy
          </Button>
          <Button onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function XrayHostMatrix({
  node,
  rootDomain,
  onChange,
}: {
  node: NodeRow;
  rootDomain: string;
  onChange: () => void;
}) {
  const [editing, setEditing] = useState<Slot | null>(null);
  const [protocolDrafts, setProtocolDrafts] = useState<Record<string, string>>(() =>
    getProtoRoots(node.id),
  );
  const [openProto, setOpenProto] = useState<string | null>("vless");
  const [openGroup, setOpenGroup] = useState<string | null>(null);

  return (
    <div className="space-y-4">
      {(["vless", "vmess", "trojan"] as Proto[]).map((proto) => {
        const protocolRoot = getProtoRoots(node.id)[proto] || "";
        const slots = matrixSlots(proto);
        const open = openProto === proto;
        const groups = TRANSPORT_ORDER.map((t) => ({
          transport: t as string,
          rows: slots.filter((s) => s.transport === t),
        }));
        return (
          <Card key={proto} className={`border p-4 ${PROTO_TONE[proto]}`}>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setOpenProto(open ? null : proto)}
                className="flex items-center gap-2 text-sm font-semibold"
              >
                <ChevronDown
                  className={`h-4 w-4 transition-transform ${open ? "" : "-rotate-90"}`}
                />
                {PROTO_LABEL[proto]}
              </button>
              <Badge variant="outline" className="text-micro">
                {slots.length} configs
              </Badge>
              <DomainCombobox
                value={protocolDrafts[proto] ?? protocolRoot}
                onChange={(v) => setProtocolDrafts((d) => ({ ...d, [proto]: v }))}
                options={nodeDomainOptions(node.id, rootDomain, listTlsDomains(node.id, rootDomain))}
                placeholder={rootDomain || "VPN domain"}
                className="ml-auto w-full min-w-[240px] max-w-md"
                inputClassName="h-8 text-xs"
              />
              <Button
                size="sm"
                className="h-8 gap-1"
                onClick={() => {
                  setProtoRoot(node.id, proto, protocolDrafts[proto] ?? protocolRoot);
                  toast.success(`${PROTO_LABEL[proto]} host updated`, { important: true });
                  onChange();
                }}
              >
                <Save className="h-3.5 w-3.5" /> Save protocol host
              </Button>
            </div>
            {open && (
              <div className="space-y-2">
                {groups.map(({ transport, rows }) => {
                  const gk = `${proto}-${transport}`;
                  const gOpen = openGroup === gk;
                  const set = rows.filter((r) =>
                    getSlotDomain(node.id, proto, r.transport as Transport, r.sec, r.mode),
                  ).length;
                  return (
                    <div key={gk} className="rounded-xl border border-border/50 bg-background/40">
                      <button
                        type="button"
                        onClick={() => setOpenGroup(gOpen ? null : gk)}
                        className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3 py-2.5 text-left"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <ChevronDown
                            className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform ${gOpen ? "" : "-rotate-90"}`}
                          />
                          <span className="truncate text-sm font-semibold">
                            {TRANSPORT_LABEL[transport] ?? transport.toUpperCase()}
                          </span>
                          {transport === "xhttp" && (
                            <Badge variant="outline" className="shrink-0 text-micro">
                              {XHTTP_SLOT_MODES.length} modes
                            </Badge>
                          )}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          {set > 0 && (
                            <Badge
                              variant="outline"
                              className="text-micro text-primary border-primary/40"
                            >
                              {set} custom
                            </Badge>
                          )}
                          <Badge variant="outline" className="text-micro">
                            {rows.length} configs
                          </Badge>
                        </span>
                      </button>
                      {gOpen && (
                        <div className="space-y-3 border-t border-border/50 p-3">
                          {transport === "xhttp"
                            ? XHTTP_SLOT_MODES.map((mode) => (
                                <div key={mode} className="space-y-2">
                                  <div className="flex items-center gap-2">
                                    <Badge
                                      variant="outline"
                                      className="text-micro"
                                    >
                                      mode · {mode}
                                    </Badge>
                                    <span className="text-caption text-muted-foreground">
                                      {XHTTP_MODE_LABEL[mode]}
                                    </span>
                                  </div>
                                  <div className="space-y-2">
                                    {rows
                                      .filter((r) => r.mode === mode)
                                      .map((slot) => (
                                        <MatrixRow
                                          key={slot.key}
                                          node={node}
                                          slot={slot}
                                          rootDomain={rootDomain}
                                          onEdit={() => setEditing(slot)}
                                        />
                                      ))}
                                  </div>
                                </div>
                              ))
                            : rows.map((slot) => (
                                <MatrixRow
                                  key={slot.key}
                                  node={node}
                                  slot={slot}
                                  rootDomain={rootDomain}
                                  onEdit={() => setEditing(slot)}
                                />
                              ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        );
      })}
      {editing && (
        <SlotHostDialog
          node={node}
          rootDomain={rootDomain}
          slot={editing}
          onClose={() => setEditing(null)}
          onSaved={onChange}
        />
      )}
    </div>
  );
}

function MatrixRow({
  node,
  slot,
  rootDomain,
  onEdit,
}: {
  node: NodeRow;
  slot: Slot;
  rootDomain: string;
  onEdit: () => void;
}) {
  const proto = slot.proto as Proto;
  const transport = slot.transport as Transport;
  const isTls = slot.sec === "tls";
  const explicit = getSlotDomain(node.id, proto, transport, slot.sec, slot.mode);
  const effective = resolveSlotDomain(node.id, proto, transport, slot.sec, rootDomain, slot.mode);
  const opts = getOwnSlotOpts(node.id, proto, transport, slot.sec, slot.mode);

  return (
    <button type="button" onClick={onEdit} className="block w-full text-left">
      <Card
        className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 p-3 transition-colors sm:flex ${SEC_TONE[slot.sec]}`}
      >
        <span
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md border ${SEC_CHIP[slot.sec]}`}
        >
          {isTls ? <Lock className="h-4 w-4" /> : <LockOpen className="h-4 w-4" />}
        </span>
        <div className="min-w-0 sm:min-w-[210px]">
          <div className="truncate text-sm font-semibold">
            {PROTO_LABEL[slot.proto]} {TRANSPORT_LABEL[slot.transport]}
            {slot.mode ? ` · ${slot.mode}` : ""}
          </div>
          <div
            className={`text-micro font-medium ${isTls ? "text-success" : "text-warning"}`}
          >
            {isTls ? "TLS · port 443" : "NTLS · port 80"}
          </div>
        </div>
        <div className="col-span-3 min-w-0 flex-1 sm:col-span-1">
          <div className="truncate font-mono text-xs">{effective || "not set"}</div>
          {isTls && opts.sni && (
            <div className="truncate font-mono text-caption text-muted-foreground">
              SNI {opts.sni}
            </div>
          )}
        </div>
        <div className="col-span-3 flex shrink-0 flex-wrap items-center gap-1.5 sm:col-span-1">
          {explicit && (
            <Badge variant="outline" className="text-micro">
              custom host
            </Badge>
          )}
          {isTls && opts.sni && (
            <Badge variant="outline" className="text-micro">
              custom SNI
            </Badge>
          )}
          {isTls && opts.allowInsecure && (
            <Badge variant="outline" className="border-destructive/40 text-micro text-destructive">
              allowInsecure
            </Badge>
          )}
          <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
        </div>
      </Card>
    </button>
  );
}

function SlotHostDialog({
  node,
  rootDomain,
  slot,
  onClose,
  onSaved,
}: {
  node: NodeRow;
  rootDomain: string;
  slot: Slot;
  onClose: () => void;
  onSaved: () => void;
}) {
  const proto = slot.proto as Proto;
  const transport = slot.transport as Transport;
  const own = getOwnSlotOpts(node.id, proto, transport, slot.sec, slot.mode);
  const [value, setValue] = useState(getSlotDomain(node.id, proto, transport, slot.sec, slot.mode));
  const [sni, setSni] = useState(own.sni ?? "");
  const [allowInsecure, setAllowInsecure] = useState(!!own.allowInsecure);
  const inherited = getProtoRoots(node.id)[proto] || rootDomain;
  const isTls = slot.sec === "tls";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            {PROTO_LABEL[slot.proto]} {TRANSPORT_LABEL[slot.transport]}
            {slot.mode ? (
              <Badge variant="outline" className="font-mono text-micro">
                {slot.mode}
              </Badge>
            ) : null}
            <Badge variant="outline" className={`gap-1 text-micro ${SEC_CHIP[slot.sec]}`}>
              {isTls ? <Lock className="h-2.5 w-2.5" /> : <LockOpen className="h-2.5 w-2.5" />}
              {slot.sec.toUpperCase()}
            </Badge>
          </DialogTitle>
          <DialogDescription>
            {isTls
              ? "Address, TLS server name and certificate handling for this one config."
              : "NTLS config — only the dial address is used, no SNI and no certificate."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Address</Label>
            <DomainCombobox
              value={value}
              onChange={setValue}
              options={nodeDomainOptions(node.id, rootDomain, listTlsDomains(node.id, rootDomain)).filter((o) => !isTls || o.tls)}
              placeholder={inherited || "host.example.com"}
            />
            <p className="text-xs text-muted-foreground">
              Blank = inherit {inherited || "the node domain"}.
            </p>
          </div>
          {isTls && (
            <>
              <div className="space-y-1.5">
                <Label>Custom SNI <span className="font-normal text-muted-foreground">(defaults to the address, then the root domain)</span></Label>
                <Input
                  value={sni}
                  onChange={(e) => setSni(e.target.value)}
                  placeholder={value.trim() || inherited || "host.example.com"}
                  className="font-mono"
                />
                <p className="text-xs text-muted-foreground">
                  Keep the node's real domain here when the address points at a CDN edge.
                </p>
              </div>
              <div className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-muted/20 px-3 py-2">
                <div className="min-w-0">
                  <div className="text-sm">Allow insecure</div>
                  <div className="text-xs text-muted-foreground">
                    Adds <span className="font-mono">allowInsecure=true</span> to this config only.
                  </div>
                </div>
                <Switch checked={allowInsecure} onCheckedChange={setAllowInsecure} />
              </div>
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              setSlotDomain(node.id, proto, transport, slot.sec, value, slot.mode);
              setSlotOpts(
                node.id,
                proto,
                transport,
                slot.sec,
                { sni: isTls ? sni : "", host: getOwnSlotOpts(node.id, proto, transport, slot.sec, slot.mode).host, allowInsecure: isTls && allowInsecure },
                slot.mode,
              );
              toast.success(`${slotName(slot)} updated`, { important: true });
              onSaved();
              onClose();
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------- add host ------------------------------- */

function AddHostDialog({
  node,
  rootDomain,
  onClose,
  onSaved,
}: {
  node: NodeRow;
  rootDomain: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  const [tagsRaw, setTagsRaw] = useState("");
  const [tls, setTls] = useState<boolean | null>(null);
  const [wildcard, setWildcard] = useState(false);
  const [wildcardRoot, setWildcardRoot] = useState("");
  const [sni, setSni] = useState("");
  const [busy, setBusy] = useState(false);
  const [cert, setCert] = useState<{ chain: string; issuedAt?: number } | null>(null);

  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const addr = address.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    setError(null);
    if (!addr) {
      setError("Enter a domain or address");
      return;
    }
    setBusy(true);
    if (!addr.startsWith("*.")) {
      try {
        const dns = await checkHostDns({ data: { host: addr, nodeIps: nodeAddresses(node) } });
        if (!dns.ok) {
          setBusy(false);
          setError(`${addr} cannot be added: it ${dns.detail}. Point its DNS A record to ${nodeAddresses(node).join(", ") || "the node IP"} and try again.`);
          return;
        }
      } catch (e) {
        setBusy(false);
        setError(`Could not check ${addr}: ${(e as Error)?.message || "DNS lookup failed"}`);
        return;
      }
    }
    const entry = upsertNodeHost(node.id, {
      address: addr,
      label: label.trim() || undefined,
      tags: parseTags(tagsRaw),
      tls: !!tls,
      wildcard: !!tls && wildcard,
      wildcardRoot: wildcard
        ? wildcardRoot.trim() || addr.split(".").slice(-2).join(".")
        : undefined,
      sni: tls ? sni.trim() || undefined : undefined,
      validation: {
        state: tls ? "unknown" : "valid",
        detail: tls ? undefined : "NTLS host — no TLS validation required",
      },
    });

    if (tls) {
      const wildRoot = wildcard ? wildcardRoot.trim() || addr.split(".").slice(-2).join(".") : undefined;
      // The node may already serve a valid certificate for this name (e.g. an
      // existing wildcard or a domain added earlier). Reuse it instead of
      // asking the node to re-issue.
      let reuse = false;
      if (!addr.startsWith("*.")) {
        try {
          const pre = await checkHostTls({ data: { host: addr, nodeIps: nodeAddresses(node) } });
          reuse = canReuseNodeCert(pre.nodeCert, addr, { wildcardRoot: wildRoot });
        } catch {
          reuse = false;
        }
      }
      const sanList = [
        rootDomain,
        wildRoot ? `*.${wildRoot}` : addr,
      ];
      const issued = reuse
        ? { ok: true, detail: "existing certificate reused", log: "", issued: [] as string[] }
        : await issueNodeCerts(node, sanList);
      if (reuse) toast.info(`${addr} is already covered by the node's certificate — reusing it`);
      if (!issued.ok) {
        setNodeHostValidation(node.id, entry.id, { state: "invalid", checkedAt: Date.now(), detail: issued.detail });
        setBusy(false);
        onSaved();
        onClose();
        toast.error(`Certificate could not be issued for ${addr}: ${issued.detail}${issued.log ? ` — ${issued.log.split("\n").filter(Boolean).slice(-2).join(" ")}` : ""}`);
        return;
      }

      let verified = false;
      try {
        const res = await checkHostTls({ data: { host: addr, nodeIps: nodeAddresses(node) } });
        verified = res.ok;
        setNodeHostValidation(node.id, entry.id, {
          state: res.ok ? "valid" : "invalid",
          checkedAt: Date.now(),
          detail: res.detail,
          resolvedIps: res.resolvedIps,
        });
        if (!res.ok) setError(`Certificate was issued, but ${addr} is not serving it yet: ${res.detail}`);
      } catch (e) {
        const detail = `Validation failed: ${(e as Error)?.message || "request error"}`;
        setNodeHostValidation(node.id, entry.id, { state: "invalid", checkedAt: Date.now(), detail });
        setError(detail);
      }

      const exported = verified ? await exportNodeCert(node) : null;
      setBusy(false);
      onSaved();
      if (!verified) return;
      toast.success(`${addr} verified on this node`, { important: true });
      if (exported?.ok) {
        setCert({ chain: exported.fullchain, issuedAt: exported.issuedAt });
        return;
      }
      onClose();
      return;
    }

    toast.success(`${addr} added`, { important: true });
    setBusy(false);
    onSaved();
    onClose();
  };

  if (cert) {
    return <CertDialog chain={cert.chain} issuedAt={cert.issuedAt} onClose={onClose} />;
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add domain</DialogTitle>
          <DialogDescription>
            <CountryFlag code={node.country} /> {node.tag || node.id} — this domain is stored on this node only.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Domain / address</Label>
            <Input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="cdn.example.com"
              className="font-mono"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>
                Label <span className="text-muted-foreground font-normal">(optional)</span>
              </Label>
              <Input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Cloudflare edge"
              />
            </div>
            <div className="space-y-1.5">
              <Label>
                Tags <span className="text-muted-foreground font-normal">(for sorting)</span>
              </Label>
              <Input
                value={tagsRaw}
                onChange={(e) => setTagsRaw(e.target.value)}
                placeholder="#cdn #bug"
                className="font-mono"
              />
            </div>
          </div>

          <div className="rounded-lg border border-border/60 bg-muted/20 p-3 space-y-3">
            <div className="text-sm font-medium">Do you want to enable TLS for this domain?</div>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant={tls === true ? "default" : "outline"}
                className="gap-1"
                onClick={() => setTls(true)}
              >
                <Lock className="w-3.5 h-3.5" /> Yes
              </Button>
              <Button
                type="button"
                size="sm"
                variant={tls === false ? "default" : "outline"}
                className="gap-1"
                onClick={() => setTls(false)}
              >
                <LockOpen className="w-3.5 h-3.5" /> No
              </Button>
            </div>

            {tls === true && (
              <div className="space-y-3 pt-1">
                <div className="flex items-center justify-between rounded-md border border-border/60 bg-background px-3 py-2">
                  <div>
                    <div className="text-sm">Wildcard certificate</div>
                    <div className="text-xs text-muted-foreground">
                      Off = a simple cert for this exact domain.
                    </div>
                  </div>
                  <Switch checked={wildcard} onCheckedChange={setWildcard} />
                </div>
                {wildcard && (
                  <div className="space-y-1.5">
                    <Label>Wildcard root</Label>
                    <Input
                      value={wildcardRoot}
                      onChange={(e) => setWildcardRoot(e.target.value)}
                      placeholder="example.com"
                      className="font-mono"
                    />
                    <p className="text-xs text-muted-foreground">
                      Certificate issued for *.{wildcardRoot.trim() || "example.com"}
                    </p>
                  </div>
                )}
                <p className="text-xs text-muted-foreground">
                  The node issues the certificate, the panel verifies it, then the public chain is
                  shown so you can paste it into your CDN.
                </p>
              </div>
            )}
            {tls === false && (
              <p className="text-xs text-muted-foreground">
                NTLS domain — only the host matters; no SNI and no certificate.
              </p>
            )}
          </div>
          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="break-words">{error}</span>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={save}
            disabled={busy || tls === null || !address.trim()}
            className="gap-1"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
            {tls ? "Add, issue & verify" : "Add domain"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------- host card ------------------------------ */

function ValidationBadge({ host }: { host: NodeHostEntry }) {
  if (!host.tls) {
    return (
      <Badge variant="outline" className="gap-1">
        <LockOpen className="w-3 h-3" /> NTLS
      </Badge>
    );
  }
  const s = host.validation.state;
  if (s === "valid")
    return (
      <Badge className="gap-1 bg-success/15 text-success border-success/30" variant="outline">
        <ShieldCheck className="w-3 h-3" /> TLS verified
      </Badge>
    );
  if (s === "invalid")
    return (
      <Badge
        variant="outline"
        className="gap-1 bg-destructive/15 text-destructive border-destructive/30"
      >
        <ShieldAlert className="w-3 h-3" /> not served by node
      </Badge>
    );
  if (s === "checking")
    return (
      <Badge variant="outline" className="gap-1">
        <Loader2 className="w-3 h-3 animate-spin" /> checking
      </Badge>
    );
  return (
    <Badge variant="outline" className="gap-1">
      <ShieldAlert className="w-3 h-3" /> unverified
    </Badge>
  );
}

function HostCard({
  node,
  host,
  onChange,
}: {
  node: NodeRow;
  host: NodeHostEntry;
  onChange: () => void;
}) {
  const [checking, setChecking] = useState(false);
  const [editing, setEditing] = useState(false);
  const validate = async () => {
    if (!host.tls) {
      toast.info("NTLS host — no validation needed");
      return;
    }
    setChecking(true);
    try {
      const res = await checkHostTls({
        data: { host: host.address, nodeIps: nodeAddresses(node) },
      });
      setNodeHostValidation(node.id, host.id, {
        state: res.ok ? "valid" : "invalid",
        checkedAt: Date.now(),
        detail: res.detail,
        resolvedIps: res.resolvedIps,
      });
      toast[res.ok ? "success" : "error"](res.detail);
    } catch (e) {
      const detail = `Validation failed: ${(e as Error)?.message || "request error"}`;
      setNodeHostValidation(node.id, host.id, { state: "invalid", checkedAt: Date.now(), detail });
      toast.error(detail);
    }
    setChecking(false);
    onChange();
  };

  const reissue = async () => {
    setChecking(true);
    const res = await issueNodeCerts(node, [node.vpnDomain || "", host.address]);
    if (!res.ok) {
      setChecking(false);
      const detail = `Certificate could not be issued: ${res.detail || "unknown error"}`;
      setNodeHostValidation(node.id, host.id, { state: "invalid", checkedAt: Date.now(), detail });
      toast.error(detail);
      onChange();
      return;
    }
    toast.success(`Certificate issued for ${host.address}`, { important: true });
    await validate();
  };

  return (
    <Card className="p-4 bg-card/60 backdrop-blur border-border/60 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xl"><CountryFlag code={node.country} /></span>
        <div className="min-w-0 flex-1">
          <div className="font-semibold font-mono truncate">{host.address}</div>
          <div className="text-xs text-muted-foreground truncate">
            {host.label || "Host"} · {countryName(node.country) || node.country} (
            {(node.country || "XX").toUpperCase()})
            {host.wildcard ? ` · wildcard *.${host.wildcardRoot}` : ""}
          </div>
        </div>
        {(host.tags ?? []).map((t) => (
          <Badge key={t} variant="outline" className="font-mono text-micro">
            #{t}
          </Badge>
        ))}
        <ValidationBadge host={host} />
        <Button
          size="sm"
          variant="outline"
          className="gap-1"
          onClick={validate}
          disabled={checking || !host.tls}
        >
          {checking ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <RefreshCw className="w-3.5 h-3.5" />
          )}{" "}
          Validate
        </Button>
        <Button size="sm" variant="outline" className="gap-1" onClick={() => setEditing(true)}>
          <Pencil className="w-3.5 h-3.5" /> Edit
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="gap-1 text-destructive"
          onClick={() => {
            const used = hostUsages(node.id, host.address, getProtoRoots(node.id), getSlotDomains(node.id));
            if (used.length) {
              toast.error(`${host.address} is still used by ${used.length} config${used.length === 1 ? "" : "s"}`, {
                description: used.map((u) => u.where).join(" · "),
              });
              return;
            }
            deleteNodeHost(node.id, host.id);
            toast.success("Host removed", { important: true });
            onChange();
          }}
        >
          <Trash2 className="w-3.5 h-3.5" />
        </Button>
        {host.tls ? (
          <>
            <Button size="sm" variant="outline" className="gap-1" onClick={reissue} disabled={checking || !!node.isMaster}>
              <RefreshCw className="w-3.5 h-3.5" /> Re-issue cert
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="gap-1 text-destructive"
              onClick={() => {
                const used = hostUsages(node.id, host.address, getProtoRoots(node.id), getSlotDomains(node.id));
                if (used.length && !window.confirm(
                  `These configs use ${host.address} and will fall back to the node's default certificate:\n\n${used.map((u) => "• " + u.where).join("\n")}\n\nRemove the certificate anyway?`,
                )) return;
                upsertNodeHost(node.id, { id: host.id, tls: false, cert: undefined, wildcard: false, validation: { state: "unknown" } });
                toast.success("Certificate removed — domain is now non-TLS", { important: true });
                if (!node.isMaster) {
                  const rest = listTlsDomains(node.id, node.vpnDomain || "").filter((d) => d !== host.address.trim().toLowerCase());
                  if (rest.length) void issueNodeCerts(node, rest, [host.address.trim().toLowerCase()]);
                }
                onChange();
              }}
            >
              <ShieldAlert className="w-3.5 h-3.5" /> Delete cert
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="outline"
            className="gap-1"
            disabled={checking || !!node.isMaster}
            onClick={() => {
              upsertNodeHost(node.id, { id: host.id, tls: true, validation: { state: "unknown" } });
              void reissue();
            }}
          >
            <ShieldCheck className="w-3.5 h-3.5" /> Issue cert
          </Button>
        )}
      </div>

      {host.validation.detail && (
        <div
          className={`text-xs rounded-md px-3 py-2 border ${
            host.validation.state === "valid"
              ? "border-success/30 bg-success/10 text-success"
              : host.validation.state === "invalid"
                ? "border-destructive/30 bg-destructive/10 text-destructive"
                : "border-border/60 bg-muted/20 text-muted-foreground"
          }`}
        >
          {host.validation.detail}
        </div>
      )}

      <Button asChild size="sm" variant="outline">
        <Link to="/configs" search={{ node: node.id, host: host.address }}>Create a profile for this host</Link>
      </Button>

      {editing && (
        <EditHostDialog
          node={node}
          host={host}
          onClose={() => setEditing(false)}
          onSaved={onChange}
        />
      )}
    </Card>
  );
}

function EditHostDialog({
  node,
  host,
  onClose,
  onSaved,
}: {
  node: NodeRow;
  host: NodeHostEntry;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [address, setAddress] = useState(host.address);
  const [label, setLabel] = useState(host.label ?? "");
  const [tagsRaw, setTagsRaw] = useState((host.tags ?? []).map((t) => `#${t}`).join(" "));
  const [tls, setTls] = useState(host.tls);
  const [wildcard, setWildcard] = useState(host.wildcard);
  const [wildcardRoot, setWildcardRoot] = useState(host.wildcardRoot ?? "");
  const [sni, setSni] = useState(host.sni ?? "");

  const save = () => {
    const addr = address.trim().toLowerCase();
    if (!addr) {
      toast.error("Address is required");
      return;
    }
    const changedAddress = addr !== host.address;
    upsertNodeHost(node.id, {
      id: host.id,
      address: addr,
      label: label.trim() || undefined,
      tags: parseTags(tagsRaw),
      tls,
      wildcard: tls && wildcard,
      wildcardRoot:
        tls && wildcard ? wildcardRoot.trim() || addr.split(".").slice(-2).join(".") : undefined,
      sni: tls ? sni.trim() || undefined : undefined,
      validation: tls
        ? changedAddress
          ? { state: "unknown", detail: "Address changed — re-validate this host" }
          : host.validation
        : { state: "valid", detail: "NTLS host — no TLS validation required" },
    });
    toast.success("Host updated", { important: true });
    onSaved();
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit domain</DialogTitle>
          <DialogDescription>
            <CountryFlag code={node.country} /> {node.tag || node.id}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Domain / address</Label>
            <Input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="font-mono"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Label</Label>
              <Input value={label} onChange={(e) => setLabel(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>Tags</Label>
              <Input
                value={tagsRaw}
                onChange={(e) => setTagsRaw(e.target.value)}
                placeholder="#cdn"
                className="font-mono"
              />
            </div>
          </div>
          <div className="flex items-center justify-between rounded-md border border-border/60 bg-muted/20 px-3 py-2">
            <div className="text-sm">TLS enabled</div>
            <Switch checked={tls} onCheckedChange={setTls} />
          </div>
          {tls && (
            <>
              <div className="flex items-center justify-between rounded-md border border-border/60 bg-muted/20 px-3 py-2">
                <div className="text-sm">Wildcard certificate</div>
                <Switch checked={wildcard} onCheckedChange={setWildcard} />
              </div>
              {wildcard && (
                <div className="space-y-1.5">
                  <Label>Wildcard root</Label>
                  <Input
                    value={wildcardRoot}
                    onChange={(e) => setWildcardRoot(e.target.value)}
                    className="font-mono"
                    placeholder="example.com"
                  />
                </div>
              )}
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
