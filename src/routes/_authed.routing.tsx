import { CountryFlag } from "@/components/ui/country-flag";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import {
  Route as RouteIcon,
  Shield,
  Globe2,
  Plus,
  Trash2,
  Server,
  Zap,
  Cloud,
  Sparkles,
  Ban,
  KeyRound,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Radio,
  X,
  Users,
  RotateCcw,
  RefreshCw,
} from "lucide-react";
import { api, type Outbound } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { ProtocolBadge } from "@/components/ui/protocol-badge";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import {
  listNodes,
  flagFor,
  countryName,
  type NodeRow,
  syncPolicyToNodes,
  nodeRpc,
} from "@/lib/nodes-store";
import {
  getNodeRouting,
  setNodePorts,
  setNodeDns,
  setNodePolicy,
  setNodeTorrent,
  resolveTorrentBlock,
  clearNodeRouting,
  clearOutboundFromNodeRouting,
  selectNodeForKey,
  syncRoutingToAgent,
} from "@/lib/node-routing-store";
import {
  clearOutboundReferences,
  loadOutboundScopes,
} from "@/lib/account-outbound-store";
import { PageBody, PageHeader } from "@/components/patterns/page";
import { ProfileScopePicker } from "@/components/scope-pills";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { kvGet, kvPatch } from "@/lib/panel-kv";
import { getPushStatus, onPushStatusChange } from "@/lib/node-push-status-store";
import { effectiveXrayRuleSet, parseXrayRuleSet, XRAY_FLEET_SCOPE, XRAY_RULE_SETS_KEY, type XrayRuleSetScopes } from "@/lib/xray-rule-sets";

export const Route = createFileRoute("/_authed/routing")({
  head: () => ({ meta: [
{ title: "Routing & outbounds — ReignovaX VPN" },
{ name: "description", content: "Manage ReignovaX VPN routing and outbound connections." },
{ property: "og:title", content: "Routing & outbounds — ReignovaX VPN" },
{ property: "og:description", content: "Manage ReignovaX VPN routing and outbound connections." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
] }),
  component: RoutingPage,
});

const SCOPE_KEY = "grvpn.routing.scope";
function readScope(): string {
  try {
    return localStorage.getItem(SCOPE_KEY) || "";
  } catch {
    return "";
  }
}
function writeScope(v: string) {
  try {
    localStorage.setItem(SCOPE_KEY, v);
  } catch {}
}

type Tab = "ports" | "dns" | "outbounds" | "rules";

const PORT_PRESETS: { label: string; tcp?: string[]; udp?: string[]; desc: string }[] = [
  {
    label: "BitTorrent",
    tcp: ["6881-6889", "6969", "51413"],
    udp: ["6881-6889", "6969", "51413", "1337"],
    desc: "Common torrent tracker & DHT ports",
  },
  {
    label: "SMTP (spam)",
    tcp: ["25", "465", "587", "2525"],
    desc: "Outbound mail — blocks abuse from your VPS",
  },
  { label: "IRC", tcp: ["6667", "6660-6669", "7000"], desc: "Legacy IRC networks" },
  {
    label: "Napster/P2P",
    tcp: ["6699", "4662"],
    udp: ["4665", "4672"],
    desc: "Older peer-to-peer",
  },
];

const DNS_PRESETS: { key: string; label: string; ips: [string, string]; hint?: string }[] = [
  {
    key: "opendns",
    label: "OpenDNS",
    ips: ["208.67.222.222", "208.67.220.220"],
    hint: "Family filter",
  },
  { key: "google", label: "Google", ips: ["8.8.8.8", "8.8.4.4"], hint: "Reliable" },
  { key: "quad9", label: "Quad9", ips: ["9.9.9.9", "149.112.112.112"], hint: "Malware filter" },
  { key: "adguard", label: "AdGuard", ips: ["94.140.14.14", "94.140.15.15"], hint: "Ads blocked" },
];

function RoutingPage() {
  const [tab, setTab] = useState<Tab>("ports");
  const nodes = listNodes();
  const [scope, setScope] = useState<string>(() => readScope());
  useEffect(() => {
    writeScope(scope);
  }, [scope]);
  // if the stored scope points to a node that no longer exists, fall back to global
  useEffect(() => {
    if (scope && !nodes.find((n) => n.id === scope)) setScope("");
  }, [scope, nodes]);

  const scopedNode = nodes.find((n) => n.id === scope) || null;

  return (
    <PageBody>
      <PageHeader
        icon={RouteIcon}
        title="Routing & outbounds"
        description="Port blocks, DNS and custom outbounds — globally or per node."
        actions={<ProfileScopePicker compact nodes={nodes} scope={scope} onScope={setScope} />}
      />

      <Tabs value={tab} onValueChange={value => setTab(value as Tab)}>
        <TabsList className="h-auto w-full flex-wrap justify-start sm:w-auto">
          <TabsTrigger value="ports"><Ban className="size-3.5" />Blocked ports</TabsTrigger>
          <TabsTrigger value="dns"><Globe2 className="size-3.5" />DNS</TabsTrigger>
          <TabsTrigger value="outbounds"><RouteIcon className="size-3.5" />Outbounds</TabsTrigger>
          <TabsTrigger value="rules"><Shield className="size-3.5" />Xray rule files</TabsTrigger>
        </TabsList>
      </Tabs>

      {tab === "ports" && <PortsPanel node={scopedNode} />}
      {tab === "dns" && <DnsPanel node={scopedNode} />}
      {tab === "outbounds" && <OutboundsPanel node={scopedNode} />}
      {tab === "rules" && <XrayRuleSets key={scopedNode?.id ?? XRAY_FLEET_SCOPE} node={scopedNode} />}
    </PageBody>
  );
}

function XrayRuleSets({ node }: { node: NodeRow | null }) {
  const client = useQueryClient();
  const [lastSync, setLastSync] = useState<{ at: number; nodes: NodeRow[] } | null>(null);
  const [, updatePushStatus] = useState(0);
  useEffect(() => onPushStatusChange(() => updatePushStatus((version) => version + 1)), []);
  const queryKey = [XRAY_RULE_SETS_KEY];
  const { data: scopes, isLoading } = useQuery({
    queryKey,
    queryFn: async () => await kvGet<XrayRuleSetScopes>(XRAY_RULE_SETS_KEY) ?? {},
  });
  const id = node?.id ?? XRAY_FLEET_SCOPE;
  const active = effectiveXrayRuleSet(scopes, id);
  const inherited = Boolean(node && !Object.hasOwn(scopes ?? {}, id));
  const [draft, setDraft] = useState<{ domains: string; ips: string; autoRefresh: boolean } | null>(null);
  const values = draft ?? { domains: active.domains.join("\n"), ips: active.ips.join("\n"), autoRefresh: active.autoRefresh === true };
  const tokens = (text: string) => text.trim().split(/[\s,]+/).filter(Boolean);
  const parsed = parseXrayRuleSet({ domains: tokens(values.domains), ips: tokens(values.ips), autoRefresh: values.autoRefresh });
  const save = useMutation({
    mutationFn: async (inherit: boolean) => {
      if (!inherit && !parsed) throw new Error("Check the rule set names.");
      const next = await kvPatch<XrayRuleSetScopes>(XRAY_RULE_SETS_KEY, inherit ? {} : { [id]: parsed }, inherit ? [id] : []);
      if (!next) throw new Error("The panel could not save the rule set.");
      return next;
    },
    onSuccess: (next) => {
      client.setQueryData(queryKey, next);
      setDraft(null);
      const targets = (node ? [node] : listNodes().filter((row) => !Object.hasOwn(next, row.id)))
        .filter((row) => row.status !== "disabled");
      setLastSync({ at: Date.now(), nodes: targets });
      for (const target of targets) syncPolicyToNodes(target.id);
      toast.success(targets.length ? "Rule set saved. Node sync queued." : "Rule set saved.", { important: true });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <section className="space-y-5 rounded-xl border bg-card p-4 sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">GeoIP and GeoSite rules</h2>
        <Badge variant="outline">{inherited ? "Inherited" : node ? "Node override" : "Fleet default"}</Badge>
      </div>
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          {inherited ? "This node inherits the global rule set. Saving here creates a node override." :
            node ? "This node uses its own rule set." : "Nodes inherit these lists unless they have a node override."}
          {" "}Matching destinations are blocked before account routing is applied.
        </p>
        <div className="grid gap-4 md:grid-cols-2">
          <RuleCategories title="Domain categories" example="geosite:category-ads-all" value={values.domains}
            disabled={isLoading || save.isPending} onChange={(domains) => setDraft({ ...values, domains })} />
          <RuleCategories title="IP categories" example="geoip:private" value={values.ips}
            disabled={isLoading || save.isPending} onChange={(ips) => setDraft({ ...values, ips })} />
        </div>
        <p className="text-xs text-muted-foreground">Enter one category per line. A custom entry such as ext:custom.dat:category requires that file on each serving node.</p>
        <XrayRuleUpload node={node} />
        <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
          <div>
            <Label htmlFor="xray-geo-refresh">Refresh official rule files weekly</Label>
            <p className="text-xs text-muted-foreground">Xray updates the installed GeoIP Lite and GeoSite files in the background. Leave off on low-memory nodes.</p>
          </div>
          <Switch id="xray-geo-refresh" checked={values.autoRefresh} disabled={isLoading || save.isPending}
            onCheckedChange={(autoRefresh) => setDraft({ ...values, autoRefresh })} />
        </div>
        {!parsed && <p role="alert" className="text-sm text-destructive">Use valid category names and up to 64 entries per list.</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={!parsed || !draft || isLoading || save.isPending} onClick={() => save.mutate(false)}>
            {save.isPending ? "Saving…" : node ? "Save node override" : "Save global rules"}
          </Button>
          {node && !inherited && <Button type="button" variant="outline" disabled={save.isPending} onClick={() => save.mutate(true)}>Use global rules</Button>}
        </div>
        {!!lastSync?.nodes.length && <ul aria-label="Latest node delivery" className="max-h-64 divide-y overflow-y-auto rounded-lg border">
          {lastSync.nodes.map((target) => {
            const status = getPushStatus(target.id);
            const result = status && status.at >= lastSync.at ? status : null;
            return <li key={target.id} className="flex flex-wrap items-center justify-between gap-2 p-2 text-sm">
              <span>{target.tag || target.id}</span>
              <span className="text-muted-foreground" title={result?.detail}>
                {result?.applied ? "Applied" : result?.mirrored && result.ok ? "Awaiting node" : result ? result.detail || "Apply failed" : "Queued"}
              </span>
            </li>;
          })}
        </ul>}
      </div>
    </section>
  );
}

function RuleCategories({ title, example, value, disabled, onChange }: {
  title: string; example: string; value: string; disabled: boolean; onChange: (value: string) => void;
}) {
  const [entry, setEntry] = useState("");
  const items = [...new Set(value.split(/[\s,]+/).filter(Boolean))];
  const add = () => {
    const added = entry.toLowerCase().split(/[\s,]+/).filter(Boolean);
    if (added.length) onChange([...new Set([...items, ...added])].join("\n"));
    setEntry("");
  };
  return <div className="min-w-0 space-y-3 rounded-lg border bg-background/60 p-3">
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-medium">{title}</h3><Badge variant="outline">{items.length} / 64</Badge>
    </div>
    <div className="flex gap-2">
      <Input aria-label={title} placeholder={example} value={entry} disabled={disabled} onChange={(event) => setEntry(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); add(); } }} />
      <Button type="button" variant="outline" disabled={disabled || !entry.trim()} onClick={add}>Add</Button>
    </div>
    <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
      {items.map((item) => <span key={item} className="inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-1 text-xs">
        <code className="truncate" title={item}>{item}</code>
        <button type="button" aria-label={`Remove ${item}`} disabled={disabled} className="rounded px-0.5 hover:text-destructive"
          onClick={() => onChange(items.filter((candidate) => candidate !== item).join("\n"))}><X className="size-3" /></button>
      </span>)}
      {!items.length && <p className="text-xs text-muted-foreground">No categories configured.</p>}
    </div>
    <details>
      <summary className="cursor-pointer text-xs text-muted-foreground">Edit list as text</summary>
      <Textarea aria-label={`${title} as text`} className="mt-2 font-mono text-xs" value={value} disabled={disabled}
        spellCheck={false} maxLength={8192} onChange={(event) => onChange(event.target.value)} />
    </details>
  </div>;
}

function XrayRuleUpload({ node }: { node: NodeRow | null }) {
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState<"domain" | "ip">("domain");
  const [tag, setTag] = useState("");
  const [selected, setSelected] = useState<string[] | null>(null);
  const [uploading, setUploading] = useState(false);
  const [results, setResults] = useState<Record<string, string>>({});
  const nodes = (node ? [node] : listNodes()).filter((row) => row.status !== "disabled" && row.protocols.includes("xray"));
  const targets = nodes.filter((row) => selected === null || selected.includes(row.id));
  const fileError = file && (!/^[a-z0-9][a-z0-9_-]{0,63}\.dat$/.test(file.name) || ["geoip.dat", "geosite.dat"].includes(file.name)
    ? "Choose a custom lowercase .dat filename."
    : !file.size || file.size > 32 * 1024 * 1024 ? "Choose a file up to 32 MiB." : "");
  const upload = async () => {
    if (!file || fileError || !targets.length || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(tag)) return;
    setUploading(true);
    setResults(Object.fromEntries(targets.map((target) => [target.id, "Queued"])));
    try {
      const checksum = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      const sha256 = Array.from(new Uint8Array(checksum), (byte) => byte.toString(16).padStart(2, "0")).join("");
      let current = 0;
      await Promise.all(Array.from({ length: Math.min(3, targets.length) }, async () => {
        for (let target = targets[current++]; target; target = targets[current++]) {
          const display = (status: string) => setResults((prior) => ({ ...prior, [target.id]: status }));
          try {
            for (let offset = 0; offset < file.size; offset += 192 * 1024) {
              const bytes = new Uint8Array(await file.slice(offset, offset + 192 * 1024).arrayBuffer());
              let binary = "";
              for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
              const payload = { name: file.name, sha256, tag, kind, size: file.size, offset, data: btoa(binary) };
              let result = await nodeRpc(target, "xray.asset_chunk", payload);
              if (!result.ok && /timeout|unreachable|network/i.test(result.detail)) result = await nodeRpc(target, "xray.asset_chunk", payload);
              if (!result.ok) throw new Error(result.detail);
              const reply = result.data?.node ?? result.data;
              const uploaded = offset + bytes.length;
              if (reply?.uploaded !== uploaded || (uploaded === file.size && reply?.sha256 !== sha256)) throw new Error("The node did not confirm the file.");
              display(uploaded === file.size ? "Installed and verified" : `Uploading ${Math.floor(uploaded * 100 / file.size)}%`);
            }
          } catch (error) {
            display(error instanceof Error ? error.message : "File transfer failed");
          }
        }
      }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not read the file");
    } finally {
      setUploading(false);
    }
  };
  return <div className="space-y-3 rounded-lg border p-3">
    <h4 className="text-sm font-semibold">Upload a custom rule file</h4>
    <div className="grid gap-3 md:grid-cols-3">
      <Label className="space-y-2"><span>Rule file</span>
        <Input type="file" accept=".dat" disabled={uploading} onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
      </Label>
      <Label className="space-y-2"><span>File type</span>
        <select value={kind} disabled={uploading} onChange={(event) => setKind(event.target.value === "ip" ? "ip" : "domain")}
          className="h-9 w-full rounded-md border bg-background px-2"><option value="domain">GeoSite</option><option value="ip">GeoIP</option></select>
      </Label>
      <Label className="space-y-2"><span>Category to verify</span>
        <Input value={tag} disabled={uploading} maxLength={64} onChange={(event) => setTag(event.target.value.toLowerCase().trim())} placeholder="example-category" />
      </Label>
    </div>
    {!node && <div className="space-y-2" aria-label="Upload target nodes">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">Destination nodes <span className="text-muted-foreground">· {targets.length} selected</span></span>
        <Button type="button" size="sm" variant="ghost" disabled={uploading || !nodes.length}
          onClick={() => setSelected(targets.length === nodes.length ? [] : null)}>{targets.length === nodes.length ? "Clear selection" : "Select all"}</Button>
      </div>
      <div className="grid max-h-48 gap-2 overflow-y-auto sm:grid-cols-2">
        {nodes.map((row) => <Label key={row.id} className="flex min-w-0 items-center gap-2.5 rounded-md border bg-background/55 px-2.5 py-2">
          <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={selected === null || selected.includes(row.id)} disabled={uploading} onChange={(event) => {
            const current = selected ?? nodes.map((item) => item.id);
            setSelected(event.target.checked ? [...current, row.id] : current.filter((id) => id !== row.id));
          }} />
          <span className="min-w-0">
            <span className="block truncate">{row.tag || row.id}</span>
            {row.vpnDomain && <span className="block truncate text-xs text-muted-foreground">{row.vpnDomain}</span>}
          </span>
        </Label>)}
      </div>
      {!nodes.length && <p className="text-xs text-muted-foreground">Add an Xray node before uploading a file.</p>}
    </div>}
    {fileError && <p role="alert" className="text-xs text-destructive">{fileError}</p>}
    <Button type="button" size="sm" variant="outline" disabled={uploading || !file || !!fileError || !targets.length || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(tag)}
      onClick={() => void upload()}>{uploading ? "Uploading…" : `Upload to ${targets.length} ${targets.length === 1 ? "node" : "nodes"}`}</Button>
    {!!Object.keys(results).length && <ul aria-live="polite" className="max-h-40 divide-y overflow-y-auto">
      {Object.entries(results).map(([id, status]) => <li key={id} className="flex flex-wrap justify-between gap-2 py-2 text-xs">
        <span>{nodes.find((row) => row.id === id)?.tag || id}</span><span>{status}</span>
      </li>)}
    </ul>}
  </div>;
}

function ScopePill({
  active,
  onClick,
  label,
  hint,
  hasOverride,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  hint?: string;
  hasOverride?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      title={hint}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition",
        active
          ? "border-primary/60 bg-primary/15 text-primary"
          : "border-border/60 bg-background/40 text-muted-foreground hover:border-primary/40 hover:text-foreground",
      )}
    >
      {label}
      {hasOverride && !active && (
        <span className="h-1.5 w-1.5 rounded-full bg-warning" title="Has override" />
      )}
    </button>
  );
}

// ---------- Ports ----------
function PortsPanel({ node }: { node: NodeRow | null }) {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["routing", "ports"],
    queryFn: () => api.nodes.getPorts(),
    placeholderData: (prev) => prev,
  });
  const [tcp, setTcp] = useState("");
  const [udp, setUdp] = useState("");
  const [tick, setTick] = useState(0); // re-read local override
  const override = node ? getNodeRouting(node.id).ports : undefined;
  const source: { tcp: string[]; udp: string[] } = override
    ? { tcp: override.tcp, udp: override.udp }
    : { tcp: data?.tcp ?? [], udp: data?.udp ?? [] };

  useEffect(() => {
    setTcp(source.tcp.join(", "));
    setUdp(source.udp.join(", "));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, node?.id, tick]);

  const save = useMutation({
    mutationFn: (payload: { tcp: string[]; udp: string[] }) => {
      if (node) {
        setNodePorts(node.id, payload);
        return Promise.resolve(payload);
      }
      return api.nodes.savePorts(payload);
    },
    onSuccess: async (res: any) => {
      if (node) {
        setTick((t) => t + 1);
        const ok = await syncRoutingToAgent(node.id, () => syncPolicyToNodes(node.id));
        toast[ok ? "success" : "error"](
          ok
            ? `Applied to ${node.tag || node.id}`
            : `Saved locally — agent sync to ${node.tag || node.id} failed after retries`,
        );
        return;
      }
      qc.setQueryData(["routing", "ports"], res);
      syncPolicyToNodes();
      toast.success("Firewall updated", { important: true });
    },
    onError: (e: any) => toast.error(e?.message || "Failed to update"),
  });

  const parse = (s: string) =>
    s
      .split(/[,\s]+/)
      .map((x) => x.trim())
      .filter(Boolean);
  const currentTcp = parse(tcp);
  const currentUdp = parse(udp);

  const addPreset = (p: (typeof PORT_PRESETS)[number]) => {
    const merge = (cur: string[], add: string[] = []) => Array.from(new Set([...cur, ...add]));
    save.mutate({ tcp: merge(currentTcp, p.tcp), udp: merge(currentUdp, p.udp) });
  };
  const removePort = (proto: "tcp" | "udp", port: string) => {
    const t = proto === "tcp" ? currentTcp.filter((x) => x !== port) : currentTcp;
    const u = proto === "udp" ? currentUdp.filter((x) => x !== port) : currentUdp;
    save.mutate({ tcp: t, udp: u });
  };

  const resetToGlobal = () => {
    if (!node) return;
    setNodePorts(node.id, null);
    setTick((t) => t + 1);
    toast.success(`Reverted ${node.tag || node.id} to global`, { important: true });
  };

  return (
    <div className="space-y-5">
      <ScopeBanner node={node} hasOverride={!!override} onReset={resetToGlobal} />

      <TorrentBlockCard node={node} />

      {/* Presets */}
      <div className="rounded-xl border border-border/60 bg-card/60 p-4">
        <div className="mb-3 flex items-center gap-2 text-sm font-medium">
          <Sparkles className="h-4 w-4 text-warning" /> Quick presets
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {PORT_PRESETS.map((p) => (
            <button
              key={p.label}
              onClick={() => addPreset(p)}
              disabled={save.isPending}
              className="group flex items-center justify-between rounded-lg border border-border/60 bg-background/40 px-3 py-2.5 text-left transition hover:border-primary/50 hover:bg-primary/5 disabled:opacity-50"
            >
              <div>
                <div className="text-sm font-medium">{p.label}</div>
                <div className="text-xs text-muted-foreground">{p.desc}</div>
              </div>
              <Plus className="h-4 w-4 text-muted-foreground group-hover:text-primary" />
            </button>
          ))}
        </div>
      </div>

      {/* Custom */}
      <div className="rounded-xl border border-border/60 bg-card/60 p-4">
        <div className="mb-3 flex items-center gap-2 text-sm font-medium">
          <Ban className="h-4 w-4 text-destructive" /> Custom port list
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label className="text-xs text-muted-foreground">TCP ports</Label>
            <Input
              value={tcp}
              onChange={(e) => setTcp(e.target.value)}
              placeholder="25, 6881-6889, 6969"
              className="mt-1 font-mono text-sm"
            />
          </div>
          <div>
            <Label className="text-xs text-muted-foreground">UDP ports</Label>
            <Input
              value={udp}
              onChange={(e) => setUdp(e.target.value)}
              placeholder="6881-6889, 1337"
              className="mt-1 font-mono text-sm"
            />
          </div>
        </div>
        <div className="mt-3 flex justify-end">
          <Button
            onClick={() => save.mutate({ tcp: currentTcp, udp: currentUdp })}
            disabled={save.isPending}
          >
            {save.isPending ? "Saving…" : "Save & apply"}
          </Button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Use commas, spaces, or ranges (e.g. <code>6881-6889</code>). Rules are enforced with{" "}
          <code>iptables</code> on FORWARD + OUTPUT and re-applied automatically on reboot.
        </p>
      </div>

      {/* Active chips */}
      <div className="grid gap-4 sm:grid-cols-2">
        <ActivePortChips
          title="TCP blocked"
          ports={currentTcp}
          onRemove={(p) => removePort("tcp", p)}
        />
        <ActivePortChips
          title="UDP blocked"
          ports={currentUdp}
          onRemove={(p) => removePort("udp", p)}
        />
      </div>
    </div>
  );
}

function ActivePortChips({
  title,
  ports,
  onRemove,
}: {
  title: string;
  ports: string[];
  onRemove: (p: string) => void;
}) {
  return (
    <div className="rounded-xl border border-border/60 bg-card/60 p-4">
      <div className="mb-2 text-sm font-medium">
        {title} <span className="text-muted-foreground">({ports.length})</span>
      </div>
      {ports.length === 0 ? (
        <div className="text-xs text-muted-foreground">Nothing blocked.</div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {ports.map((p) => (
            <button
              key={p}
              onClick={() => onRemove(p)}
              className="group inline-flex items-center gap-1 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-0.5 font-mono text-xs text-destructive hover:bg-destructive/20"
            >
              {p}
              <X className="h-3 w-3 opacity-60 group-hover:opacity-100" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- DNS ----------
function DnsPanel({ node }: { node: NodeRow | null }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["routing", "dns"], queryFn: () => api.nodes.getDns(), placeholderData: (prev) => prev });
  const [primary, setPrimary] = useState("");
  const [secondary, setSecondary] = useState("");
  const [blockDoh, setBlockDoh] = useState(false);
  const [tick, setTick] = useState(0);
  const override = node ? getNodeRouting(node.id).dns : undefined;
  useEffect(() => {
    if (override) {
      setPrimary(override.primary || "");
      setSecondary(override.secondary || "");
      setBlockDoh(!!override.block_doh);
      return;
    }
    if (!data) return;
    setPrimary(data.primary || "");
    setSecondary(data.secondary || "");
    setBlockDoh(!!data.block_doh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, node?.id, tick]);

  const save = useMutation({
    mutationFn: (payload: {
      primary?: string;
      secondary?: string;
      block_doh?: boolean;
      preset?: string;
    }) => {
      if (node) {
        let p = payload.primary ?? primary;
        let s = payload.secondary ?? secondary;
        if (payload.preset) {
          const preset = DNS_PRESETS.find((x) => x.key === payload.preset);
          if (preset) {
            p = preset.ips[0];
            s = preset.ips[1];
          }
        }
        setNodeDns(node.id, {
          primary: p,
          secondary: s,
          block_doh: !!(payload.block_doh ?? blockDoh),
        });
        return Promise.resolve({
          primary: p,
          secondary: s,
          block_doh: !!(payload.block_doh ?? blockDoh),
        });
      }
      return api.nodes.saveDns(payload);
    },
    onSuccess: async (res: any) => {
      if (node) {
        setTick((t) => t + 1);
        const ok = await syncRoutingToAgent(node.id, () => syncPolicyToNodes(node.id));
        toast[ok ? "success" : "error"](
          ok
            ? `Applied to ${node.tag || node.id}`
            : `Saved locally — agent sync to ${node.tag || node.id} failed after retries`,
        );
        return;
      }
      qc.setQueryData(["routing", "dns"], { ...data, ...res });
      syncPolicyToNodes();
      toast.success("DNS applied", { important: true });
    },
    onError: (e: any) => toast.error(e?.message || "Failed to update"),
  });

  const resetToGlobal = () => {
    if (!node) return;
    setNodeDns(node.id, null);
    setTick((t) => t + 1);
    toast.success(`Reverted ${node.tag || node.id} to global`, { important: true });
  };

  return (
    <div className="space-y-5">
      <ScopeBanner node={node} hasOverride={!!override} onReset={resetToGlobal} />

      <div className="rounded-xl border border-border/60 bg-card/60 p-4">
        <div className="mb-3 flex items-center gap-2 text-sm font-medium">
          <Sparkles className="h-4 w-4 text-warning" /> Presets
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {DNS_PRESETS.map((p) => (
            <button
              key={p.key}
              onClick={() => save.mutate({ preset: p.key, block_doh: blockDoh })}
              disabled={save.isPending}
              className="group flex items-center justify-between rounded-lg border border-border/60 bg-background/40 px-3 py-2.5 text-left transition hover:border-primary/50 hover:bg-primary/5 disabled:opacity-50"
            >
              <div>
                <div className="text-sm font-medium">{p.label}</div>
                <div className="font-mono text-xs text-muted-foreground">{p.ips.join(" · ")}</div>
              </div>
              {p.hint && (
                <Badge variant="outline" className="text-xs text-muted-foreground">
                  {p.hint}
                </Badge>
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-xl border border-border/60 bg-card/60 p-4">
        <div className="mb-3 flex items-center gap-2 text-sm font-medium">
          <Globe2 className="h-4 w-4 text-primary" /> Custom resolvers
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label className="text-xs text-muted-foreground">Primary DNS</Label>
            <Input
              value={primary}
              onChange={(e) => setPrimary(e.target.value)}
              placeholder="1.1.1.1"
              className="mt-1 font-mono text-sm"
            />
          </div>
          <div>
            <Label className="text-xs text-muted-foreground">Secondary DNS</Label>
            <Input
              value={secondary}
              onChange={(e) => setSecondary(e.target.value)}
              placeholder="1.0.0.1"
              className="mt-1 font-mono text-sm"
            />
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between rounded-lg border border-border/60 bg-background/40 px-3 py-2.5">
          <div>
            <div className="text-sm font-medium">Block DNS-over-HTTPS bypass</div>
            <div className="text-xs text-muted-foreground">
              Adds known DoH endpoints (Google, Quad9, OpenDNS…) to the blocklist so browsers can't
              skip your DNS.
            </div>
          </div>
          <Switch checked={blockDoh} onCheckedChange={setBlockDoh} />
        </div>
        <div className="mt-3 flex justify-end">
          <Button
            onClick={() => save.mutate({ primary, secondary, block_doh: blockDoh })}
            disabled={save.isPending}
          >
            {save.isPending ? "Saving…" : "Save & apply"}
          </Button>
        </div>
      </div>
    </div>
  );
}

// ---------- Outbounds ----------
function OutboundsPanel({ node }: { node: NodeRow | null }) {
  const qc = useQueryClient();
  const { data: outs = [] } = useQuery({
    queryKey: ["outbounds"],
    queryFn: () => api.outbounds.list(),
    refetchInterval: 15_000,
  });
  const [addKind, setAddKind] = useState<null | Outbound["kind"]>(null);

  const remove = useMutation({
    onError: (e: Error) => toast.error(e?.message || "Action failed"),
    mutationFn: async (id: string) => {
      // Delete first. Cleanup used to run before this call, so a single failing
      // cleanup request (missing account, policy 404) aborted the whole thing
      // and the outbound could never be uninstalled.
      try {
        await api.outbounds.remove(id);
      } catch (e) {
        const msg = (e as Error)?.message || "";
        // Already gone on the agent — keep going and clean the panel side.
        if (!/404|not found|unknown outbound/i.test(msg)) throw e;
      }

      const policy = await api.outbounds.getPolicy().catch(() => null);
      if (
        policy &&
        (policy.default === id || Object.values(policy.byProtocol || {}).includes(id))
      ) {
        await api.outbounds
          .updatePolicy({
            default: policy.default === id ? null : policy.default,
            byProtocol: Object.fromEntries(
              Object.entries(policy.byProtocol).map(([protocol, value]) => [
                protocol,
                value === id ? null : value,
              ]),
            ),
          })

          .catch(() => null);
      }
      try {
        return await clearOutboundReferences(id);
      } finally {
        clearOutboundFromNodeRouting(id);
        syncPolicyToNodes();
        void qc.invalidateQueries({ queryKey: ["outbounds"] });
      }
    },
    onSuccess: (affected) => {
      qc.invalidateQueries({ queryKey: ["account-outbounds"] });
      qc.invalidateQueries({ queryKey: ["outbounds"] });
      qc.invalidateQueries({ queryKey: ["accounts"] });
      qc.invalidateQueries({ queryKey: ["accounts", "all"] });
      toast.success(affected
          ? `Outbound removed · ${affected} user${affected === 1 ? "" : "s"} returned to node defaults`
          : "Outbound removed", { important: true });
    },
  });
  const installWarp = useMutation({
    mutationFn: async (outbound: Outbound) => {
      if (!node) throw new Error("Choose a node above before installing WARP");
      await api.outbounds.update(outbound.id, { config: { ...outbound.config, nodeId: node.id } });
      return api.outbounds.installWarp(outbound.id);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["outbounds"] });
      syncPolicyToNodes(node?.id);
      toast.success(`WARP profile registered for ${node?.tag || node?.id}`, { important: true });
    },
    onError: (e: any) => toast.error(e?.message || "Outbound install failed", { duration: 10000 }),
  });
  // One WARP identity per node.
  const regenWarp = useMutation({
    mutationFn: async (outbound: Outbound) => api.outbounds.regenWarp(outbound.id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["outbounds"] });
      syncPolicyToNodes(node?.id);
      toast.success("WARP identity regenerated", { important: true });
    },
    onError: (e: any) =>
      toast.error(e?.message || "WARP key regeneration failed", { duration: 10000 }),
  });

  const override = node ? getNodeRouting(node.id).policy : undefined;
  const [, forcePolicyTick] = useState(0);
  const resetPolicy = () => {
    if (!node) return;
    setNodePolicy(node.id, null);
    forcePolicyTick((t) => t + 1);
    toast.success(`Reverted ${node.tag || node.id} policy to global`, { important: true });
  };

  const visibleOuts = outs.filter((outbound) => {
    const installedNodeId = String(
      (outbound.config as Record<string, unknown> | undefined)?.nodeId ?? "",
    );
    return !installedNodeId || installedNodeId === node?.id;
  });
  const isWarp = (o: Outbound) => o.kind === "warp" || o.kind === "warp_cf";
  /** WARP already present in this scope — only one profile per node is valid. */
  const existingWarp = visibleOuts.find(isWarp) ?? null;
  const kinds: {
    kind: Outbound["kind"];
    label: string;
    icon: any;
    hint: string;
    accent: string;
  }[] = [
    {
      kind: "warp",
      label: "Cloudflare WARP",
      icon: Cloud,
      hint: "One profile for the selected node",
      accent: "bg-primary/10 text-primary",
    },
    {
      kind: "xray_custom",
      label: "Custom Xray",
      icon: Server,
      hint: "Paste any vless / vmess / trojan URI",
      accent: "bg-success/10 text-success",
    },
  ];

  return (
    <div className="space-y-5">
      <ScopeBanner node={node} hasOverride={!!override} onReset={resetPolicy} />

      {/* Add strip */}
      <div className="rounded-xl border border-border/60 bg-card/60 p-4">
        <div className="mb-3 flex items-center gap-2 text-sm font-medium">
          <Plus className="h-4 w-4 text-primary" /> Add outbound
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          {kinds.map((k) => (
            <button
              key={k.kind}
              onClick={() => {
                if ((k.kind === "warp" || k.kind === "warp_cf") && !node) {
                  toast.error("Choose the node where WARP should be installed first");
                  return;
                }
                if ((k.kind === "warp" || k.kind === "warp_cf") && existingWarp) {
                  toast.error(
                    `WARP already exists on ${node?.tag || node?.id} — use "Rotate identity" on ${existingWarp.name} to re-register it`,
                  );
                  return;
                }
                setAddKind(k.kind);
              }}
              className={cn(
                "group flex items-start gap-3 rounded-lg border border-border/60 p-3 text-left transition hover:border-primary/50",
                k.accent,
              )}
            >
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-background/50">
                <k.icon className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-medium text-foreground">{k.label}</div>
                <div className="text-xs text-muted-foreground">{k.hint}</div>
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Routing policy */}
      <OutboundPolicyCard outbounds={visibleOuts} node={node} />

      {/* Per-user outbound assignment is intentionally managed only from the user settings page. */}

      {/* Per-user assignments */}
      <PerUserAssignments outbounds={visibleOuts} node={node} />

      {/* List */}
      <div className="rounded-xl border border-border/60 bg-card/60">
        <div className="flex items-center justify-between border-b border-border/60 p-3">
          <div className="text-sm font-medium">Configured outbounds</div>
          <Badge variant="outline" className="text-muted-foreground">
            {visibleOuts.length}
          </Badge>
        </div>
        {visibleOuts.length === 0 ? (
          <div className="flex flex-col items-center gap-2 p-10 text-center">
            <Radio className="h-8 w-8 text-muted-foreground/60" />
            <div className="text-sm font-medium">No custom outbounds yet</div>
            <div className="text-xs text-muted-foreground">
              Traffic flows through <span className="font-medium text-primary">GRVPN Proxy</span> —
              the server's native IP (fastest, lowest ping).
            </div>
          </div>
        ) : (
          <ul className="divide-y divide-border/60">
            {visibleOuts.map((o) => (
              <li key={o.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="flex min-w-0 items-center gap-3">
                  <div
                    className={cn(
                      "flex h-9 w-9 shrink-0 items-center justify-center rounded-md",
                      o.kind === "warp" && "bg-warning/15 text-warning",
                      o.kind === "warp_cf" && "bg-primary/15 text-primary",
                      o.kind === "xray_custom" && "bg-success/15 text-success",
                      o.kind === "direct" && "bg-muted text-muted-foreground",
                    )}
                  >
                    {o.kind === "warp" || o.kind === "warp_cf" ? (
                      <Cloud className="h-4 w-4" />
                    ) : o.kind === "xray_custom" ? (
                      <Server className="h-4 w-4" />
                    ) : (
                      <Shield className="h-4 w-4" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <div className="truncate text-sm font-medium">{o.name}</div>
                      <StatusPill status={o.status} />
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {o.kind === "xray_custom"
                        ? String((o.config as any).scheme || "xray") +
                          " · " +
                          String((o.config as any).server || "")
                        : o.kind === "warp_cf"
                          ? "cloudflare-warp"
                          : o.kind}
                      {o.note ? ` · ${o.note}` : ""}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {isWarp(o) && o.status !== "active" && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => installWarp.mutate(o)}
                      disabled={installWarp.isPending}
                    >
                      {installWarp.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Zap className="h-3.5 w-3.5" />
                      )}
                      Install
                    </Button>
                  )}
                  {isWarp(o) && o.status === "active" && (
                    <>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => regenWarp.mutate(o)}
                        disabled={regenWarp.isPending}
                        title="Register a replacement WARP identity"
                      >
                        {regenWarp.isPending ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        Rotate identity
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => installWarp.mutate(o)}
                        disabled={installWarp.isPending}
                        title="Re-run the WARP installer on this node"
                      >
                        {installWarp.isPending ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Zap className="h-3.5 w-3.5" />
                        )}
                        Repair
                      </Button>
                    </>
                  )}

                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      if (
                        !window.confirm(
                          `Uninstall "${o.name}"? Users pinned to it fall back to the server IP (GRVPN Proxy).`,
                        )
                      )
                        return;
                      remove.mutate(o.id);
                    }}
                    disabled={remove.isPending}
                    className="text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex items-start gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3 text-xs text-muted-foreground">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        <div>
          Once created, open any account (SSH or Xray) and pick an outbound to pin that user's
          traffic through it.
        </div>
      </div>

      {addKind && <AddOutboundDialog kind={addKind} node={node} onClose={() => setAddKind(null)} />}
    </div>
  );
}

const POLICY_PROTOS: { key: string; label: string; hint: string; xray: boolean }[] = [
  { key: "vmess", label: "VMess", hint: "All VMess inbound users", xray: true },
  { key: "vless", label: "VLESS", hint: "All VLESS inbound users", xray: true },
  { key: "trojan", label: "Trojan", hint: "All Trojan inbound users", xray: true },

  { key: "ssh", label: "SSH", hint: "Stored — OS routing not applied yet", xray: false },
];

function OutboundPolicyCard({ outbounds, node }: { outbounds: Outbound[]; node: NodeRow | null }) {
  const qc = useQueryClient();
  const { data: policy } = useQuery({
    queryKey: ["outbound-policy"],
    queryFn: () => api.outbounds.getPolicy(),
    refetchInterval: 30_000,
  });
  const [draft, setDraft] = useState<{ default: string; byProtocol: Record<string, string> }>({
    default: "",
    byProtocol: {},
  });
  const [tick, setTick] = useState(0);
  const override = node ? getNodeRouting(node.id).policy : undefined;
  useEffect(() => {
    if (override) {
      setDraft({
        default: override.default ?? "",
        byProtocol: Object.fromEntries(
          POLICY_PROTOS.map((p) => [p.key, override.byProtocol?.[p.key] ?? ""]),
        ),
      });
      return;
    }
    if (!policy) return;
    setDraft({
      default: policy.default ?? "",
      byProtocol: Object.fromEntries(
        POLICY_PROTOS.map((p) => [p.key, policy.byProtocol?.[p.key] ?? ""]),
      ),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [policy, node?.id, tick]);

  const save = useMutation({
    mutationFn: async () => {
      const payload = {
        default: draft.default || null,
        byProtocol: Object.fromEntries(
          Object.entries(draft.byProtocol).map(([k, v]) => [k, v || null]),
        ),
      };
      if (node) {
        setNodePolicy(node.id, payload);
        return payload;
      }
      return api.outbounds.updatePolicy(payload);
    },
    onSuccess: async () => {
      if (node) {
        setTick((t) => t + 1);
        const ok = await syncRoutingToAgent(node.id, () => syncPolicyToNodes(node.id));
        toast[ok ? "success" : "error"](
          ok
            ? `Policy applied to ${node.tag || node.id}`
            : `Saved locally — agent sync to ${node.tag || node.id} failed after retries`,
        );
        return;
      }
      qc.invalidateQueries({ queryKey: ["outbound-policy"] });
      syncPolicyToNodes();
      toast.success("Routing policy applied", { important: true });
    },
    onError: (e: any) => toast.error(e?.message || "Save failed"),
  });

  const active = outbounds.filter((o) => o.status === "active");
  const options = [
    { id: "", name: "⚡ GRVPN Proxy — fastest (server native IP)" },
    ...active.map((o) => ({ id: o.id, name: `${o.name} · ${o.kind}` })),
  ];

  return (
    <div className="rounded-xl border border-border/60 bg-card/60 p-4">
      <div className="mb-3 flex items-center gap-2 text-sm font-medium">
        <RouteIcon className="h-4 w-4 text-primary" /> Routing policy
        <span className="text-xs font-normal text-muted-foreground">
          —{" "}
          {node ? (
            <>
              for{" "}
              <span className="font-medium text-foreground">
                <CountryFlag code={node.country} /> {node.tag || node.id}
              </span>{" "}
              · per-user rules still win
            </>
          ) : (
            "per-user rules always win over these"
          )}
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-lg border border-primary/30 bg-primary/5 p-3">
          <div className="text-xs font-medium text-primary">Global default</div>
          <div className="mb-2 text-xs text-muted-foreground">
            Catch-all for any Xray traffic not matched by a per-user or per-protocol rule.
          </div>
          <select
            value={draft.default}
            onChange={(e) => setDraft((d) => ({ ...d, default: e.target.value }))}
            className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm"
          >
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </div>

        {POLICY_PROTOS.map((p) => (
          <div
            key={p.key}
            className={cn(
              "rounded-lg border border-border/60 bg-background/40 p-3",
              !p.xray && "opacity-70",
            )}
          >
            <div className="flex items-center gap-2 text-xs font-medium">
              {p.label}
              {!p.xray && (
                <Badge
                  variant="outline"
                  className="border-warning/40 bg-warning/10 text-micro text-warning"
                >
                  preview
                </Badge>
              )}
            </div>
            <div className="mb-2 text-xs text-muted-foreground">{p.hint}</div>
            <select
              value={draft.byProtocol[p.key] ?? ""}
              onChange={(e) =>
                setDraft((d) => ({
                  ...d,
                  byProtocol: { ...d.byProtocol, [p.key]: e.target.value },
                }))
              }
              className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm"
            >
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>

      <div className="mt-3 flex items-center justify-between gap-2">
        <div className="text-xs text-muted-foreground">
          Priority: per-user &gt; per-protocol &gt; global default. Only active outbounds are
          selectable.
        </div>
        <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending}>
          {save.isPending ? (
            <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
          ) : (
            <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
          )}
          Save & apply
        </Button>
      </div>
    </div>
  );
}

function StatusPill({ status }: { status: Outbound["status"] }) {
  if (status === "active")
    return (
      <Badge
        variant="outline"
        className="border-success/40 bg-success/10 text-xs text-success"
      >
        <CheckCircle2 className="mr-1 h-3 w-3" />
        active
      </Badge>
    );
  if (status === "pending")
    return (
      <Badge
        variant="outline"
        className="border-warning/40 bg-warning/10 text-xs text-warning"
      >
        pending
      </Badge>
    );
  return (
    <Badge variant="outline" className="border-destructive/40 bg-destructive/10 text-xs text-destructive">
      error
    </Badge>
  );
}

function AddOutboundDialog({
  kind,
  node,
  onClose,
}: {
  kind: Outbound["kind"];
  node: NodeRow | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(
    kind === "warp"
      ? `Cloudflare WARP${node ? ` · ${node.tag || node.id}` : ""}`
      : kind === "warp_cf"
        ? "Cloudflare WARP"
        : "Xray outbound",
  );
  const [uri, setUri] = useState("");

  const create = useMutation({
    mutationFn: async () =>
      api.outbounds.create({
        name,
        kind,
        uri: kind === "xray_custom" ? uri : undefined,
        config: node ? { nodeId: node.id } : {},
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["outbounds"] });
      toast.success("Outbound saved", { important: true });
      onClose();
    },
    onError: (e: any) => toast.error(e?.message || "Failed to save"),
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-border/60 bg-card p-5 elev-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold">
              Add{" "}
              {kind === "warp" || kind === "warp_cf"
                ? "Cloudflare WARP outbound"
                : "custom Xray outbound"}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {kind === "warp" &&
                `One WARP identity is registered for ${node?.tag || node?.id || "the selected node"}. Use "Rotate identity" to replace its registration.`}
              {kind === "warp_cf" &&
                `One-click Cloudflare WARP via wgcf for ${node?.tag || node?.id || "the selected node"}. Each node can have its own WARP profile.`}
              {kind === "xray_custom" && "Paste any vless://, vmess://, trojan:// or ss:// URI."}
            </p>
          </div>
          <Button size="icon" variant="ghost" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="space-y-3">
          <div>
            <Label className="text-xs">Name</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} className="mt-1" />
          </div>
          {kind === "xray_custom" && (
            <div>
              <Label className="text-xs flex items-center gap-1">
                <KeyRound className="h-3 w-3" /> Xray URI
              </Label>
              <Input
                value={uri}
                onChange={(e) => setUri(e.target.value)}
                placeholder="vless://uuid@host:443?…"
                className="mt-1 font-mono text-xs"
              />
            </div>
          )}
          {(kind === "warp" || kind === "warp_cf") && (
            <div className="rounded-lg border border-border/60 bg-background/40 p-3 text-xs text-muted-foreground">
              After saving, click <strong>Install</strong> on the outbound card to register the
              outbound and generate the WireGuard profile.
            </div>
          )}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => create.mutate()}
            disabled={create.isPending || (kind === "xray_custom" && !uri.trim())}
          >
            {create.isPending ? "Saving…" : "Save outbound"}
          </Button>
        </div>
      </div>
    </div>
  );
}

// ---------- Shared: scope banner + per-user assignments ----------

// ---------- Torrent blocking ----------
// Torrents are allowed by default. The panel-wide switch applies to every
// server; a server can override it. Accounts marked "Allow torrents" or
// "Unlock all" stay exempt on servers that block.
function TorrentBlockCard({ node }: { node: NodeRow | null }) {
  const qc = useQueryClient();
  const { data: global } = useQuery({
    queryKey: ["routing", "torrent"],
    queryFn: () => api.nodes.getTorrent(),
    placeholderData: (prev) => prev,
  });
  const [tick, setTick] = useState(0);
  const override = useMemo(
    () => (node ? getNodeRouting(node.id).torrent : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [node?.id, tick],
  );
  const globalOn = global?.block === true;
  const effective = node ? resolveTorrentBlock(override, global) : globalOn;

  const save = useMutation({
    mutationFn: async (block: boolean) => {
      if (node) {
        setNodeTorrent(node.id, { block });
        return { block };
      }
      return api.nodes.saveTorrent(block);
    },
    onSuccess: async (res) => {
      if (node) {
        setTick((t) => t + 1);
        const ok = await syncRoutingToAgent(node.id, () => syncPolicyToNodes(node.id));
        toast[ok ? "success" : "error"](
          ok
            ? `Torrents ${res.block ? "blocked" : "allowed"} on ${node.tag || node.id}`
            : `Saved — sending to ${node.tag || node.id} failed after retries`,
        );
        return;
      }
      qc.setQueryData(["routing", "torrent"], res);
      syncPolicyToNodes();
      toast.success(res.block ? "Torrents blocked on every server without its own setting" : "Torrents allowed on every server without its own setting", { important: true });
    },
    onError: (e: any) => toast.error(e?.message || "Failed to update"),
  });

  const followPanel = () => {
    if (!node) return;
    setNodeTorrent(node.id, null);
    setTick((t) => t + 1);
    void syncRoutingToAgent(node.id, () => syncPolicyToNodes(node.id));
    toast.success(`${node.tag || node.id} now follows the panel setting`, { important: true });
  };

  return (
    <div className="rounded-xl border border-border/60 bg-card/60 p-4">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <Shield className="h-4 w-4 text-primary" /> Block torrents
            <Badge variant="outline" className={cn("text-micro", effective ? "border-destructive/40 text-destructive" : "border-success/40 text-success")}>
              {effective ? "blocked" : "allowed"}
            </Badge>
            {node && (
              <Badge variant="outline" className="text-micro text-muted-foreground">
                {override ? "this server's own setting" : `following panel (${globalOn ? "blocked" : "allowed"})`}
              </Badge>
            )}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            Off by default. Accounts with "Allow torrents" or "Unlock all" stay allowed.
          </div>
        </div>
        <Switch
          checked={effective}
          disabled={save.isPending}
          onCheckedChange={(v) => save.mutate(v)}
          aria-label="Block torrents"
        />
      </div>
      {node && override && (
        <div className="mt-3 flex justify-end">
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={followPanel}>
            <RotateCcw className="mr-1 h-3 w-3" /> Use panel setting
          </Button>
        </div>
      )}
    </div>
  );
}

function ScopeBanner({
  node,
  hasOverride,
  onReset,
}: {
  node: NodeRow | null;
  hasOverride: boolean;
  onReset: () => void;
}) {
  if (!node) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-background/40 px-3 py-2 text-xs text-muted-foreground">
        <Globe2 className="h-3.5 w-3.5 text-primary" />
        Editing the <span className="font-medium text-foreground">global default</span>. Changes
        apply to every node without an override.
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs">
      <Server className="h-3.5 w-3.5 text-primary" />
      <span>
        Editing{" "}
        <span className="font-medium text-foreground">
          <CountryFlag code={node.country} /> {node.tag || node.id}
        </span>
        {node.ip && (
          <span className="ml-1 font-mono text-xs text-muted-foreground">({node.ip})</span>
        )}
      </span>
      {hasOverride ? (
        <Badge
          variant="outline"
          className="border-warning/40 bg-warning/10 text-micro text-warning"
        >
          override active
        </Badge>
      ) : (
        <Badge variant="outline" className="text-micro text-muted-foreground">
          using global
        </Badge>
      )}
      {hasOverride && (
        <Button size="sm" variant="ghost" className="ml-auto h-6 px-2 text-xs" onClick={onReset}>
          <RotateCcw className="mr-1 h-3 w-3" /> Revert to global
        </Button>
      )}
    </div>
  );
}

function PerUserAssignments({ outbounds, node }: { outbounds: Outbound[]; node: NodeRow | null }) {
  const [search, setSearch] = useState("");
  const [visibleCount, setVisibleCount] = useState(25);
  const term = useDeferredValue(search.trim().toLowerCase());
  const { data: allAccounts = [] } = useQuery({
    queryKey: ["accounts", "all"],
    queryFn: () => api.accounts.list(),
  });
  const { data: scopes = {} } = useQuery({ queryKey: ["account-outbounds"], queryFn: loadOutboundScopes });
  const nodesById = new Map(listNodes().map((item) => [item.id, item]));
  const outMap = useMemo(() => Object.fromEntries(outbounds.map((o) => [o.id, o])), [outbounds]);
  const filtered = allAccounts.flatMap((account) =>
    Object.entries(scopes[account.id]?.byNode ?? {})
      .filter(([nodeId, outboundId]) => {
        if (!outboundId || (node ? node.id !== nodeId : !outMap[outboundId])) return false;
        const target = nodesById.get(nodeId);
        return !term || [account.username, account.id, nodeId, target?.tag, outMap[outboundId]?.name]
          .some((value) => value?.toLowerCase().includes(term));
      })
      .map(([nodeId, outboundId]) => ({ account, nodeId, outboundId })),
  );

  return (
    <section aria-labelledby="account-routes-title" className="rounded-xl border border-border/60 bg-card/60">
      <div className="flex flex-wrap items-center gap-3 border-b border-border/60 p-4">
        <div className="min-w-0 flex-1">
          <h3 id="account-routes-title" className="flex items-center gap-2 text-sm font-medium">
            <Users aria-hidden className="h-4 w-4 text-primary" /> Account routes
          </h3>
          <p className="mt-1 text-xs text-muted-foreground" aria-live="polite">
            {filtered.length} {filtered.length === 1 ? "assignment" : "assignments"}{node ? ` · ${node.tag || node.id}` : ""}
          </p>
        </div>
        <Input
          aria-label="Search account routes"
          placeholder="Search account, server or outbound"
          className="h-9 w-full sm:w-64"
          value={search}
          onChange={(event) => { setSearch(event.target.value); setVisibleCount(25); }}
        />
      </div>

      {filtered.length === 0 ? (
        <div className="flex flex-col items-center gap-2 p-8 text-center">
          <Radio className="h-7 w-7 text-muted-foreground/60" />
          <div className="text-sm font-medium">
            {term ? "No matching account routes" : "No account routes configured"}
          </div>
          <div className="text-xs text-muted-foreground">
            {term ? "Try a different name or clear the search." : "Choose an outbound on an account to add it here."}
          </div>
        </div>
      ) : (
        <ul className="divide-y divide-border/60">
          {filtered.slice(0, visibleCount).map(({ account: a, nodeId, outboundId }) => {
            const out = outMap[outboundId];
            const serving = nodesById.get(nodeId);
            return (
              <li key={JSON.stringify([a.id, nodeId])} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <Link
                      to="/accounts/$id"
                      params={{ id: a.uuid || a.id }}
                      className="truncate text-sm font-medium hover:text-primary hover:underline"
                    >
                      {a.username || a.id}
                    </Link>
                    <ProtocolBadge protocol={a.protocol} size="xs" />
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                    {serving ? `${flagFor(serving.country)} ${serving.tag || serving.id}` : nodeId}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-micro font-medium text-muted-foreground">
                    via
                  </span>
                  {out ? (
                    <div
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs",
                        out.kind === "warp" && "bg-warning/15 text-warning",
                        out.kind === "xray_custom" && "bg-success/15 text-success",
                        out.kind === "direct" && "bg-muted text-muted-foreground",
                      )}
                    >
                      {out.kind === "warp" ? (
                        <Cloud className="h-3 w-3" />
                      ) : out.kind === "xray_custom" ? (
                        <Server className="h-3 w-3" />
                      ) : (
                        <Shield className="h-3 w-3" />
                      )}
                      <span className="font-medium">{out.name}</span>
                      <StatusPill status={out.status} />
                    </div>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-md bg-destructive/10 px-2 py-1 text-xs text-destructive">
                      <AlertTriangle className="h-3 w-3" /> outbound missing
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {filtered.length > visibleCount && (
        <div className="border-t border-border/60 p-3 text-center">
          <Button variant="outline" size="sm" onClick={() => setVisibleCount((count) => count + 25)}>
            Show more routes
          </Button>
        </div>
      )}
    </section>
  );
}
