import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Clock, Copy, Info, KeyRound, Layers, Pencil, Plus, RotateCcw, Trash2, XCircle } from "lucide-react";
import { toast } from "sonner";
import { SectionCard } from "@/components/patterns/section-card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { DomainCombobox } from "@/components/domain-combobox";
import { api } from "@/lib/api";
import { liveStatus, nodeRpc, pushNodeUsers, syncPolicyToNodes, useNodes, type NodeRow } from "@/lib/nodes-store";
import { Checkbox } from "@/components/ui/checkbox";
import { getNodeBeats } from "@/lib/node-feed";
import { nodeDomainOptions, type NodeDomainOption } from "@/lib/node-host-entries-store";
import { listTlsDomains } from "@/lib/node-proto-roots-store";
import {
  ALPN_OPTIONS,
  ALLOCATE_STRATEGIES,
  ALLOCATE_STRATEGY_LABEL,
  CLOUDFLARE_REALITY,
  CONFIG_PROTOCOLS,
  CONFIG_TRANSPORTS,
  DEFAULT_CONGESTION,
  DEFAULT_MUX_CONCURRENCY,
  DEFAULT_SNIFF_DEST,
  FEATURE_TOGGLES,
  FEATURE_TOGGLE_LABEL,
  FINGERPRINTS,
  MUX_MAX_CONCURRENCY,
  REALITY_TRANSPORTS,
  SECURITY_LABEL,
  SNIFF_PROTOCOLS,
  SOCKOPT_MODES,
  SOCKOPT_MODE_LABEL,
  TRANSPORT_LABEL,
  XHTTP_MODES,
  XHTTP_MODE_LABEL,
  XMUX_DEFAULTS,
  configLabel,
  generatedConfigPath,
  realityTcpSpiderPath,
  effectiveSni,
  newConfigId,
  newShortId,
  portOptions,
  sharesFront,
  validateConfig,
  type ConfigAllocateStrategy,
  type ConfigErrors,
  type ConfigSecurity,
  type ConfigSockoptMode,
  type FeatureToggle,
  type NodeConfig,
} from "@/lib/node-configs";
import {
  accountsUsingConfig,
  allNodeConfigs,
  deleteNodeConfig,
  listNodeConfigs,
  saveNodeConfig,
  useNodeConfigsVersion,
} from "@/lib/node-configs-store";
import { syncFleetToAgent } from "@/lib/fleet-sub-sync";
import { copyForNode } from "@/lib/config-sync";

export function domainOptionsFor(row: NodeRow, security: ConfigSecurity): NodeDomainOption[] {
  const root = row.vpnDomain || "";
  const all = nodeDomainOptions(row.id, root, listTlsDomains(row.id, root));
  return security === "tls" ? all.filter((o) => o.tls) : all;
}

type ApplyState = { kind: "applied" | "pending" | "failed" | "disabled" | "offline"; error?: string };
type StatusRow = { id: string; rev: number; ok: boolean; error: string };

export function applyStateFor(c: NodeConfig, status: StatusRow[] | undefined, offline = false): ApplyState {
  if (!c.enabled) return { kind: "disabled" };
  if (offline) return { kind: "offline" };
  const s = status?.find((x) => x.id === c.id);
  if (!s || s.rev < c.updatedAt) return { kind: "pending" };
  return s.ok ? { kind: "applied" } : { kind: "failed", error: s.error };
}

function freePort(existing: NodeConfig[]): number {
  let port = 31000;
  const used = new Set(existing.map((c) => c.port));
  while (used.has(port)) port++;
  return port;
}

function blank(row: NodeRow, existing: NodeConfig[]): NodeConfig {
  const name = `Config ${existing.length + 1}`;
  return {
    id: newConfigId(),
    nodeId: row.id,
    name,
    protocol: "vless",
    transport: "ws",
    security: "tls",
    address: "",
    host: row.vpnDomain || "",
    sni: "",
    port: row.isMaster || row.id === "local-01" ? freePort(existing) : 443,
    path: generatedConfigPath("ws"),
    realitySpiderX: "/" + newShortId(),
    allowInsecure: false,
    enabled: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    alpn: "",
    fingerprint: "chrome",
    flow: "",
    xhttpMode: "auto",
    headerHost: "",
    grpcMultiMode: true,
    vlessEncryption: "",
    vlessDecryption: "",
    sniffingMode: "default",
    sniffingDestOverride: [...DEFAULT_SNIFF_DEST],
    sniffingMetadataOnly: "default",
    sniffingRouteOnly: "default",
    sniffingDomainsExcluded: [],
    sniffingIpsExcluded: [],
    sockoptMode: "default",
    sockoptTcpFastOpen: "default",
    sockoptTcpCongestion: "",
    sockoptTcpKeepAliveIdle: null,
    sockoptTcpKeepAliveInterval: null,
    sockoptAcceptProxyProtocol: "default",
    sockoptTcpWindowClamp: null,
    sockoptTcpUserTimeout: null,
    allocateStrategy: "default",
    allocateRefresh: null,
    allocateConcurrency: null,
    muxMode: "default",
    muxConcurrency: null,
    xmuxMode: "default",
    xmuxMaxConcurrency: XMUX_DEFAULTS.maxConcurrency,
    xmuxMaxConnections: XMUX_DEFAULTS.maxConnections,
    xmuxCMaxReuseTimes: XMUX_DEFAULTS.cMaxReuseTimes,
    xmuxHMaxRequestTimes: XMUX_DEFAULTS.hMaxRequestTimes,
    xmuxHMaxReusableSecs: XMUX_DEFAULTS.hMaxReusableSecs,
    xmuxHKeepAlivePeriod: XMUX_DEFAULTS.hKeepAlivePeriod,
  };
}

function applyChange(row: NodeRow) {
  syncPolicyToNodes(row.id);
  void syncFleetToAgent();
}

function useNodeBeat(nodeId: string) {
  return useQuery({
    queryKey: ["node-beat-configs", nodeId],
    queryFn: async () => {
      const beats = (await getNodeBeats(nodeId)) as Record<string, { configStatus?: StatusRow[] }>;
      return beats[nodeId] ?? null;
    },
    refetchInterval: 5000,
  });
}

function ApplyBadge({ state }: { state: ApplyState }) {
  if (state.kind === "applied")
    return <Badge variant="outline" className="gap-1 border-primary/40 text-primary"><CheckCircle2 className="h-3 w-3" />Applied</Badge>;
  if (state.kind === "failed")
    return <Badge variant="destructive" className="gap-1" title={state.error}><XCircle className="h-3 w-3" />Failed</Badge>;
  if (state.kind === "disabled") return <Badge variant="outline">Disabled</Badge>;
  if (state.kind === "offline") return <Badge variant="outline">Node offline</Badge>;
  return <Badge variant="outline" className="gap-1"><Clock className="h-3 w-3" />Pending</Badge>;
}

export function NodeConfigsCard({ row }: { row: NodeRow }) {
  useNodeConfigsVersion();
  const configs = listNodeConfigs(row.id);
  const beatQ = useNodeBeat(row.id);
  const status = beatQ.data?.configStatus;
  const offline = ["offline", "disabled"].includes(liveStatus(row));
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    setRetrying(true);
    try {
      const result = await pushNodeUsers(row, { freshOutbounds: true });
      if (!result.ok) toast.error(result.detail || "Could not deliver the configuration");
      else toast.info("Configuration sent. Waiting for the node to confirm.");
      await beatQ.refetch();
    } catch {
      toast.error("Could not reach the panel to retry delivery");
    } finally {
      setRetrying(false);
    }
  };
  const [editing, setEditing] = useState<NodeConfig | null>(null);
  const [deleting, setDeleting] = useState<NodeConfig | null>(null);
  const accountsQ = useQuery({ queryKey: ["accounts"], queryFn: () => api.accounts.list() });
  const nameOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of (accountsQ.data ?? []) as { id: string; username?: string }[]) m.set(a.id, a.username || a.id);
    return (id: string) => m.get(id) ?? id;
  }, [accountsQ.data]);

  const duplicate = (c: NodeConfig) => {
    let name = `${c.name} copy`;
    let i = 2;
    while (configs.some((x) => x.name.toLowerCase() === name.toLowerCase())) name = `${c.name} copy ${i++}`;
    const port = sharesFront(c) ? c.port : freePort(configs);
    const path = generatedConfigPath(c.transport);
    setEditing({ ...c, id: newConfigId(), name, port, path, realitySpiderX: "/" + newShortId(), createdAt: Date.now(), updatedAt: Date.now() });
  };

  const toggle = async (c: NodeConfig, enabled: boolean) => {
    if (!(await saveNodeConfig({ ...c, enabled }))) {
      toast.error("Could not save the configuration on the panel");
      return;
    }
    applyChange(row);
    toast.success(`${c.name} ${enabled ? "enabled" : "disabled"}`);
  };

  const affected = deleting ? accountsUsingConfig(deleting.id) : [];

  return (
    <SectionCard
      icon={Layers}
      title="Custom configs"
      meta={
        <Button size="sm" className="gap-1" onClick={() => setEditing(blank(row, configs))}>
          <Plus className="h-3.5 w-3.5" /> Add config
        </Button>
      }
    >
      {configs.length === 0 ? (
        <p className="text-sm text-muted-foreground">No configs on this node yet.</p>
      ) : (
        <div className="space-y-4">
        {CONFIG_PROTOCOLS.filter((p) => configs.some((c) => c.protocol === p)).map((proto) => (
        <div key={proto} className="space-y-1.5">
        <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{proto.toUpperCase()}</div>
        <div className="divide-y divide-border/60 rounded-lg border border-border/60">
          {configs.filter((c) => c.protocol === proto).map((c) => {
            const users = accountsUsingConfig(c.id).length;
            const st = applyStateFor(c, status, offline);
            return (
              <div key={c.id} className="space-y-1.5 px-3 py-2.5" data-testid={`config-row-${c.name}`}>
                <div className="flex flex-wrap items-center gap-3">
                  <Switch checked={c.enabled} onCheckedChange={(v) => void toggle(c, v)} aria-label={`Enable ${c.name}`} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold">{c.name}</div>
                    <div className="truncate font-mono text-xs text-muted-foreground">
                      {configLabel(c)} · :{c.port}
                      {c.path ? ` · ${c.path}` : ""}
                      {c.security === "tls" ? ` · SNI ${effectiveSni(c, row.vpnDomain || "")}` : ""}
                      {c.security === "reality" ? ` · ${c.realityDest}` : ""}
                    </div>
                  </div>
                  {c.groupId && <Badge variant="outline">Shared</Badge>}
                  <Badge variant="outline">{SECURITY_LABEL[c.security]}</Badge>
                  <ApplyBadge state={st} />
                  {(st.kind === "pending" || st.kind === "failed") && (
                    <Button size="icon" variant="ghost" aria-label={`Retry applying ${c.name}`} disabled={retrying} onClick={() => void retry()}>
                      <RotateCcw className={`h-3.5 w-3.5 ${retrying ? "animate-spin" : ""}`} />
                    </Button>
                  )}
                  <Badge variant="outline">{users} account{users === 1 ? "" : "s"}</Badge>
                  <Button size="icon" variant="ghost" aria-label={`Edit ${c.name}`} onClick={() => setEditing(c)}>
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button size="icon" variant="ghost" aria-label={`Duplicate ${c.name}`} onClick={() => duplicate(c)}>
                    <Copy className="h-3.5 w-3.5" />
                  </Button>
                  <Button size="icon" variant="ghost" aria-label={`Delete ${c.name}`} className="text-destructive" onClick={() => setDeleting(c)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
                {c.groupId && (
                  <p className="pl-12 font-mono text-xs text-muted-foreground">
                    Configured on: {[row.id, ...Object.entries(allNodeConfigs()).filter(([nid, rows]) => nid !== row.id && rows.some((x) => x.groupId === c.groupId)).map(([nid]) => nid)].join(", ")}
                  </p>
                )}
                {st.kind === "failed" && st.error && <p className="pl-12 text-xs text-destructive">{st.error}</p>}
              </div>
            );
          })}
        </div>
        </div>
        ))}
        </div>
      )}

      {editing && (
        <NodeConfigDialog
          row={row}
          initial={editing}
          siblings={configs}
          onClose={() => setEditing(null)}
          onSaved={() => setEditing(null)}
        />
      )}

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {affected.length
                ? `${affected.length} account${affected.length === 1 ? "" : "s"} use this config. It will be removed from their subscription.`
                : "No accounts use this config."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {affected.length > 0 && (
            <div className="max-h-48 overflow-auto rounded-md border border-border/60 p-2 font-mono text-xs">
              {affected.map((id) => (
                <div key={id}>{nameOf(id)}</div>
              ))}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={async () => {
                if (!deleting) return;
                if (!(await deleteNodeConfig(row.id, deleting.id))) {
                  toast.error("Could not finish deleting the configuration");
                  return;
                }
                applyChange(row);
                toast.success(`${deleting.name} deleted`);
                setDeleting(null);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SectionCard>
  );
}

function Field({ label, children, error }: { label: React.ReactNode; children: React.ReactNode; error?: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {children}
      {error}
    </div>
  );
}

function TriSelect({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: FeatureToggle;
  onChange: (v: FeatureToggle) => void;
  disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as FeatureToggle)} disabled={disabled}>
      <SelectTrigger aria-label={label} className="bg-background">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {FEATURE_TOGGLES.map((m) => (
          <SelectItem key={m} value={m}>
            {FEATURE_TOGGLE_LABEL[m]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function SniffDestPicker({
  value,
  onChange,
  disabled,
}: {
  value: string[];
  onChange: (v: string[]) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-4 rounded-md border border-input bg-background px-3 py-2">
      {SNIFF_PROTOCOLS.map((p) => (
        <label key={p} className="flex items-center gap-1.5 text-xs">
          <Checkbox
            checked={value.includes(p)}
            disabled={disabled}
            onCheckedChange={() => onChange(value.includes(p) ? value.filter((x) => x !== p) : [...value, p])}
            aria-label={`Sniff ${p}`}
          />
          <span className="font-mono">{p}</span>
        </label>
      ))}
    </div>
  );
}

function ListTextarea({
  label,
  ariaLabel,
  value,
  onChange,
  placeholder,
  error,
  disabled,
}: {
  label: string;
  ariaLabel: string;
  value: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  error?: React.ReactNode;
  disabled?: boolean;
}) {
  const [text, setText] = useState(() => value.join("\n"));
  return (
    <Field label={label} error={error}>
      <Textarea
        aria-label={ariaLabel}
        value={text}
        rows={3}
        disabled={disabled}
        placeholder={placeholder}
        className="min-h-[72px] bg-background font-mono text-xs"
        onChange={(e) => {
          setText(e.target.value);
          onChange(
            e.target.value
              .split(/[\n,]+/)
              .map((x) => x.trim())
              .filter(Boolean),
          );
        }}
      />
    </Field>
  );
}

function NodeConfigDialog({
  row,
  initial,
  siblings,
  onClose,
  onSaved,
}: {
  row: NodeRow;
  initial: NodeConfig;
  siblings: NodeConfig[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [c, setC] = useState<NodeConfig>(initial);
  const [encOn, setEncOn] = useState(() => !!(initial.vlessEncryption || initial.vlessDecryption));
  const [generatingEnc, setGeneratingEnc] = useState(false);
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState(false);
  const generateEnc = async () => {
    setGeneratingEnc(true);
    try {
      const r = await nodeRpc(row, "xray.vlessenc", {}, { timeoutMs: 25_000 });
      if (!r.ok) {
        toast.error(r.detail || "Could not generate an encryption pair on this node");
        return;
      }
      const body = (r.data?.node ?? r.data ?? {}) as {
        ok?: boolean;
        error?: string;
        pair?: { encryption?: string; decryption?: string; label?: string };
      };
      const picked = body.pair;
      if (body.ok === false || !picked?.encryption || !picked?.decryption) {
        toast.error(body.error || "Xray on this node returned no encryption pair");
        return;
      }
      const enc = String(picked.encryption);
      const dec = String(picked.decryption);
      setC((p) => ({ ...p, vlessEncryption: enc, vlessDecryption: dec }));
      setEncOn(true);
      toast.success(`Generated ${picked.label || "VLESS"} encryption on ${row.id}`);
    } finally {
      setGeneratingEnc(false);
    }
  };
  const [customPort, setCustomPort] = useState(() => !portOptions(initial.security).includes(initial.port));
  const [destError, setDestError] = useState("");
  const set = <K extends keyof NodeConfig>(k: K, v: NodeConfig[K]) => setC((p) => ({ ...p, [k]: v }));
  const errors: ConfigErrors = validateConfig(c, siblings);
  if (encOn && c.protocol === "vless" && !(c.vlessEncryption ?? "").trim() && !(c.vlessDecryption ?? "").trim()) {
    errors.vlessEncryption = "Enter both encryption tokens or turn encryption off";
  }
  const options = domainOptionsFor(row, c.security);
  const root = row.vpnDomain || "";
  const hostValue = c.host.trim().toLowerCase();
  const customNoCert = c.security === "tls" && !!hostValue && !options.some((o) => o.domain === hostValue);
  const isNew = !siblings.some((s) => s.id === c.id);
  const reality = c.security === "reality";
  const ports = portOptions(c.security);
  const sniffOff = (c.sniffingMode ?? "default") === "off";
  const customSockopt = (c.sockoptMode ?? "default") === "custom";
  const allocateOn = (c.allocateStrategy ?? "default") !== "default";
  const xmuxAvailable = c.transport === "xhttp" && c.protocol !== "vmess";
  const xmuxOn = xmuxAvailable && c.xmuxMode === "on";
  const fleet = useNodes();
  const [targets, setTargets] = useState<string[]>(() =>
    initial.groupId
      ? fleet.filter((n) => n.id !== row.id && listNodeConfigs(n.id).some((x) => x.groupId === initial.groupId)).map((n) => n.id)
      : [],
  );
  const others = fleet.filter((n) => n.id !== row.id);

  useEffect(() => {
    if (reality && !(c.realityShortIds ?? []).length) set("realityShortIds", [newShortId(8), newShortId(4)]);
    if (reality && !c.realityDest) {
      setC((p) => ({ ...p, realityDest: CLOUDFLARE_REALITY.dest, realityServerNames: [...CLOUDFLARE_REALITY.serverNames] }));
    }
  }, [reality]);

  const changeSecurity = (sec: ConfigSecurity) => {
    setC((p) => {
      const next: NodeConfig = { ...p, security: sec };
      if (sec === "reality") {
        next.protocol = "vless";
        if (!REALITY_TRANSPORTS.includes(p.transport)) {
          next.transport = "tcp";
          next.path = "";
        }
        next.flow = next.transport === "tcp" ? "xtls-rprx-vision" : "";
        next.port = portOptions(p.security).includes(p.port) ? freePort(siblings) : p.port;
        setCustomPort(true);
      } else {
        const opts = portOptions(sec);
        if (!customPort || p.security === "reality") {
          next.port = opts[0];
          setCustomPort(false);
        }
        if (sec === "ntls") next.flow = "";
        const keep = domainOptionsFor(row, sec).some((o) => o.domain === p.host.trim().toLowerCase());
        if (!keep && sec === "tls" && p.host && !p.host.includes(".")) next.host = root;
      }
      return next;
    });
  };

  const doSave = async () => {
    setSaving(true);
    if (reality && (isNew || c.realityDest !== initial.realityDest) && !row.isMaster) {
      const r = await nodeRpc(row, "reality.check_dest", { dest: c.realityDest }, { timeoutMs: 15_000 });
      const body = (r.data?.node ?? r.data ?? {}) as { ok?: boolean; error?: string };
      if (!r.ok || body.ok === false) {
        setDestError(body.error || `Could not check ${c.realityDest} from the node: ${r.detail || "node unreachable"}`);
        setSaving(false);
        return;
      }
    }
    const groupId = targets.length ? c.groupId || newConfigId() : c.groupId;
    const base = { ...c, groupId, name: c.name.trim(), path: c.path.trim(), updatedAt: Date.now() };
    const ok = await saveNodeConfig(base);
    // Apply the config on THIS node too. It used to be pushed only to the
    // additional target nodes, so a freshly added config sat "Pending" on its
    // own node until some unrelated account/policy push happened to run.
    if (!ok) {
      toast.error("The panel did not confirm the save. Try again before applying it to other nodes.");
      setSaving(false);
      return;
    }
    applyChange(row);
    const skipped: string[] = [];
    for (const nid of targets) {
      const node = fleet.find((n) => n.id === nid);
      if (!node) continue;
      const list = listNodeConfigs(nid);
      const prev = list.find((x) => x.groupId === groupId);
      const copy = copyForNode(base, row, node, prev);
      if (Object.keys(validateConfig(copy, list.filter((x) => x.id !== copy.id))).length) { skipped.push(nid); continue; }
      if (await saveNodeConfig(copy)) syncPolicyToNodes(nid);
      else skipped.push(nid);
    }
    if (groupId) {
      for (const n of others) {
        if (targets.includes(n.id)) continue;
        const stale = listNodeConfigs(n.id).find((x) => x.groupId === groupId);
        if (stale) { await deleteNodeConfig(n.id, stale.id); syncPolicyToNodes(n.id); }
      }
    }
    if (skipped.length) toast.warning(`Not pushed to ${skipped.join(", ")} — name or port conflicts there`);
    setSaving(false);
    toast.success(`${c.name.trim()} saved — applying on ${row.id}`);
    onSaved();
  };

  const save = () => {
    setTouched(true);
    setDestError("");
    if (Object.keys(errors).length) return;
    void doSave();
  };

  const err = (k: keyof ConfigErrors) =>
    (touched || k === "name" || k === "port" || k === "path") && errors[k] ? <p className="text-xs text-destructive">{errors[k]}</p> : null;

  const useCloudflare = () =>
    setC((p) => ({
      ...p,
      realityDefaultDest: p.realityDest !== CLOUDFLARE_REALITY.dest ? p.realityDest : p.realityDefaultDest,
      realityDefaultServerNames: p.realityDest !== CLOUDFLARE_REALITY.dest ? p.realityServerNames : p.realityDefaultServerNames,
      realityDest: CLOUDFLARE_REALITY.dest,
      realityServerNames: [...CLOUDFLARE_REALITY.serverNames],
    }));
  const resetReality = () =>
    setC((p) => ({ ...p, realityDest: p.realityDefaultDest || "", realityServerNames: p.realityDefaultServerNames ?? [] }));

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-4xl gap-0 overflow-y-auto p-0">
        <DialogHeader className="border-b border-border/70 bg-muted/20 px-6 py-5 pr-14">
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle>{isNew ? `Add config on ${row.id}` : `Edit ${initial.name}`}</DialogTitle>
            <Badge variant="outline">{c.protocol.toUpperCase()}</Badge>
            <Badge variant="outline">{TRANSPORT_LABEL[c.transport]}</Badge>
            <Badge variant={reality ? "secondary" : "outline"}>{SECURITY_LABEL[c.security]}</Badge>
          </div>
          <DialogDescription>
            {row.id} · {isNew ? "New custom config" : "Custom config"}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-5 px-6 py-5">
          <section className="space-y-4 rounded-xl border border-border/70 bg-muted/10 p-4">
            <div>
              <h3 className="text-sm font-semibold">Protocol</h3>
              
            </div>
            <Field label="Name" error={err("name")}>
              <Input aria-label="Config name" value={c.name} onChange={(e) => set("name", e.target.value)} placeholder="VLESS WS TLS Cloudflare" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Protocol">
                <Select
                  value={c.protocol}
                  onValueChange={(v) => {
                    const protocol = v as NodeConfig["protocol"];
                    if (protocol !== "vless") {
                      setEncOn(false);
                      setC((p) => ({ ...p, protocol, flow: "", vlessEncryption: "", vlessDecryption: "" }));
                    } else set("protocol", protocol);
                  }}
                  disabled={reality}
                >
                  <SelectTrigger aria-label="Protocol"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {CONFIG_PROTOCOLS.map((p) => <SelectItem key={p} value={p}>{p.toUpperCase()}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Transport" error={err("transport")}>
                <Select
                  value={c.transport}
                  onValueChange={(v) => {
                    const t = v as NodeConfig["transport"];
                    setC((p) => {
                      const visionOk = p.protocol === "vless" && t === "tcp" && p.security !== "ntls";
                      return {
                        ...p,
                        transport: t,
                        path: t === initial.transport ? initial.path : generatedConfigPath(t),
                        flow: visionOk ? p.flow || (p.security === "reality" ? "xtls-rprx-vision" : "") : "",
                      };
                    });
                  }}
                >
                  <SelectTrigger aria-label="Transport"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(reality ? REALITY_TRANSPORTS : CONFIG_TRANSPORTS).map((t) => <SelectItem key={t} value={t}>{TRANSPORT_LABEL[t]}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Security">
                <Select value={c.security} onValueChange={(v) => changeSecurity(v as ConfigSecurity)}>
                  <SelectTrigger aria-label="Security"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="tls">TLS</SelectItem>
                    <SelectItem value="ntls">Non-TLS</SelectItem>
                    {(c.protocol === "vless" || reality) && <SelectItem value="reality">REALITY</SelectItem>}
                  </SelectContent>
                </Select>
              </Field>
            </div>
          </section>

          <section className="grid gap-4 rounded-xl border border-border/70 bg-muted/10 p-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <h3 className="text-sm font-semibold">Connection</h3>
              
            </div>
            <Field label={<>Address <span className="font-normal text-muted-foreground">(what clients dial)</span></>} error={err("address")}>
              <Input aria-label="Address" value={c.address} onChange={(e) => set("address", e.target.value)} placeholder={c.host || root || "address"} className="font-mono" />
            </Field>
            <Field label="Port" error={err("port")}>
              <div className="flex gap-2">
                {ports.length > 0 && (
                  <Select
                    value={customPort ? "custom" : String(c.port)}
                    onValueChange={(v) => {
                      if (v === "custom") {
                        setCustomPort(true);
                        set("port", freePort(siblings));
                      } else {
                        setCustomPort(false);
                        set("port", Number(v));
                      }
                    }}
                  >
                    <SelectTrigger aria-label="Port" className="w-32"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {ports.map((p) => <SelectItem key={p} value={String(p)}>{p}</SelectItem>)}
                      <SelectItem value="custom">Custom</SelectItem>
                    </SelectContent>
                  </Select>
                )}
                {(customPort || !ports.length) && (
                  <Input
                    aria-label="Custom port"
                    type="number"
                    min={1}
                    max={65535}
                    value={c.port || ""}
                    onChange={(e) => set("port", Number(e.target.value))}
                    className="font-mono"
                  />
                )}
              </div>
              {sharesFront(c) && !errors.port && (
                <p className="text-xs text-muted-foreground">
                  {row.isMaster || row.id === "local-01"
                    ? "If the panel owns this port, select a dedicated port from Custom."
                    : `Traffic on port ${c.port} is routed to this config by its path.`}
                </p>
              )}
            </Field>

            {!reality && (
              <Field label={<>Domain / host {c.security === "tls" ? "(domains with a certificate)" : "(all node domains)"}</>} error={err("host")}>
                <DomainCombobox value={c.host} onChange={(v) => set("host", v)} options={options} placeholder={root || "host.example.com"} />
                {customNoCert && (
                  <p className="flex items-start gap-1 text-xs text-muted-foreground">
                    <Info className="mt-0.5 h-3 w-3 shrink-0" />
                    No certificate for this domain on the node — the node's default certificate will be served, and SNI stays {effectiveSni(c, root)}.
                  </p>
                )}
              </Field>
            )}
            {reality && (
              <Field label="Host" error={err("host")}>
                <Input aria-label="Host" value={c.host} onChange={(e) => set("host", e.target.value)} placeholder={root} className="font-mono" />
              </Field>
            )}
            {(c.security === "tls" || reality) && (
              <Field label={reality ? "Client SNI (one of the server names)" : "Custom SNI (optional)"} error={err("sni")}>
                <Input
                  aria-label="SNI"
                  value={c.sni}
                  onChange={(e) => set("sni", e.target.value)}
                  placeholder={reality ? (c.realityServerNames ?? [])[0] || "www.cloudflare.com" : c.host || root || "sni"}
                  className="font-mono"
                />
              </Field>
            )}
            {c.transport !== "tcp" ? (
              <Field label={c.transport === "grpc" ? "Service name" : "Path"} error={err("path")}>
                <Input aria-label={c.transport === "grpc" ? "Service name" : "Path"} value={c.path} readOnly className="bg-muted/40 font-mono" />
              </Field>
            ) : reality && (
              <Field label="Spider path">
                <Input aria-label="Spider path" value={realityTcpSpiderPath(c.realitySpiderX)} readOnly className="bg-muted/40 font-mono" />
              </Field>
            )}
            {(c.security === "tls" || reality) && (
              <Field label="Fingerprint">
                <Select value={c.fingerprint || "chrome"} onValueChange={(v) => set("fingerprint", v)}>
                  <SelectTrigger aria-label="Fingerprint"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {FINGERPRINTS.map((f) => <SelectItem key={f} value={f}>{f}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
            )}
            {c.security === "tls" && (
              <Field label="ALPN">
                <Select value={c.alpn || "auto"} onValueChange={(v) => set("alpn", v === "auto" ? "" : v)}>
                  <SelectTrigger aria-label="ALPN"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {ALPN_OPTIONS.map((a) => <SelectItem key={a || "auto"} value={a || "auto"}>{a || "Auto"}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
            )}
            {c.security === "tls" && (
              <div className="flex items-center justify-between rounded-md border border-border/60 px-3 py-2">
                <Label className="font-normal">Allow insecure</Label>
                <Switch checked={c.allowInsecure} onCheckedChange={(v) => set("allowInsecure", v)} aria-label="Allow insecure" />
              </div>
            )}
            <div className="flex items-center justify-between rounded-lg border border-border/70 bg-background/50 px-3 py-2.5 sm:col-span-2">
              <div>
                <Label className="font-medium">Enabled</Label>
                <p className="text-xs text-muted-foreground">Disabled configs are removed from subscriptions.</p>
              </div>
              <Switch checked={c.enabled} onCheckedChange={(v) => set("enabled", v)} aria-label="Enabled" />
            </div>
          </section>

          <section className="space-y-4 rounded-xl border border-border/70 bg-muted/10 p-4">
            <div>
              <h3 className="text-sm font-semibold">Transport options</h3>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {c.transport === "xhttp" && (
                <Field label="xHTTP mode">
                  <Select value={c.xhttpMode || "auto"} onValueChange={(v) => set("xhttpMode", v as NodeConfig["xhttpMode"])}>
                    <SelectTrigger aria-label="xHTTP mode"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {XHTTP_MODES.map((m) => <SelectItem key={m} value={m}>{XHTTP_MODE_LABEL[m]}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">Clients must use the same xHTTP mode.</p>
                </Field>
              )}
              {c.transport !== "tcp" && (
                <Field label="Host header (optional)" error={err("headerHost")}>
                  <Input
                    aria-label="Host header"
                    value={c.headerHost ?? ""}
                    onChange={(e) => set("headerHost", e.target.value.trim().toLowerCase())}
                    placeholder={c.host || root || "host.example.com"}
                    className="font-mono"
                  />
                </Field>
              )}
              {c.transport === "grpc" && (
                <div className="flex items-center justify-between gap-3 rounded-md border border-border/60 px-3 py-2">
                  <div>
                    <Label className="font-normal">gRPC multi mode</Label>
                    <p className="text-xs text-muted-foreground">Server multiMode; turn off for single-stream gun only.</p>
                  </div>
                  <Switch checked={c.grpcMultiMode !== false} onCheckedChange={(v) => set("grpcMultiMode", v)} aria-label="gRPC multi mode" />
                </div>
              )}
              {c.protocol === "vless" && c.transport === "tcp" && c.security !== "ntls" && (
                <div className="flex items-center justify-between gap-3 rounded-md border border-border/60 px-3 py-2">
                  <div>
                    <Label className="font-normal">XTLS Vision flow</Label>
                    <p className="text-xs text-muted-foreground">Applies xtls-rprx-vision to this TCP inbound and its links.</p>
                  </div>
                  <Switch
                    checked={c.flow === "xtls-rprx-vision"}
                    onCheckedChange={(v) => set("flow", v ? "xtls-rprx-vision" : "")}
                    aria-label="XTLS Vision flow"
                  />
                </div>
              )}
            </div>
            {c.protocol === "vless" && (
              <div className="space-y-3 rounded-lg border border-border/60 bg-background/50 p-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <Label className="font-medium">VLESS encryption</Label>
                    <p className="text-xs text-muted-foreground">
                      Post-quantum pair from <code className="font-mono">xray vlessenc</code> on the node. Off uses <code className="font-mono">none</code>.
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="gap-1"
                      disabled={generatingEnc}
                      onClick={() => void generateEnc()}
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      {generatingEnc ? "Generating…" : "Generate on node"}
                    </Button>
                    <Switch
                      checked={encOn}
                      onCheckedChange={(v) => {
                        setEncOn(v);
                        if (!v) setC((p) => ({ ...p, vlessEncryption: "", vlessDecryption: "" }));
                      }}
                      aria-label="VLESS encryption"
                    />
                  </div>
                </div>
                {encOn && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Client encryption (link)" error={err("vlessEncryption")}>
                      <Input
                        aria-label="VLESS client encryption"
                        value={c.vlessEncryption ?? ""}
                        onChange={(e) => set("vlessEncryption", e.target.value.trim())}
                        placeholder="mlkem768x25519plus..."
                        className="font-mono"
                      />
                    </Field>
                    <Field label="Server decryption (inbound)" error={err("vlessDecryption")}>
                      <Input
                        aria-label="VLESS server decryption"
                        value={c.vlessDecryption ?? ""}
                        onChange={(e) => set("vlessDecryption", e.target.value.trim())}
                        placeholder="mlkem768x25519plus..."
                        className="font-mono"
                      />
                    </Field>
                  </div>
                )}
              </div>
            )}
          </section>

          <section className="space-y-4 rounded-xl border border-border/70 bg-muted/10 p-4">
            <div>
              <h3 className="text-sm font-semibold">Inbound core options</h3>
              <p className="text-xs text-muted-foreground">
                Written into this config's Xray inbound. Default leaves the node's existing behavior unchanged.
              </p>
            </div>
            <div className="space-y-3 rounded-lg border border-border/60 bg-background/50 p-3">
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Sniffing</h4>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Default follows the node's routing/DNS/blocklist sniff decision; On and Off force it for this inbound.
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Mode">
                  <Select value={c.sniffingMode ?? "default"} onValueChange={(v) => set("sniffingMode", v as FeatureToggle)}>
                    <SelectTrigger aria-label="Sniffing mode" className="bg-background">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {FEATURE_TOGGLES.map((m) => (
                        <SelectItem key={m} value={m}>
                          {FEATURE_TOGGLE_LABEL[m]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field label="Metadata only">
                  <TriSelect
                    label="Sniffing metadata only"
                    value={c.sniffingMetadataOnly ?? "default"}
                    onChange={(v) => set("sniffingMetadataOnly", v)}
                    disabled={sniffOff}
                  />
                </Field>
                <Field label="Route only">
                  <TriSelect
                    label="Sniffing route only"
                    value={c.sniffingRouteOnly ?? "default"}
                    onChange={(v) => set("sniffingRouteOnly", v)}
                    disabled={sniffOff}
                  />
                </Field>
              </div>
              <Field label="Destination override" error={err("sniffingDestOverride")}>
                <SniffDestPicker
                  value={c.sniffingDestOverride ?? [...DEFAULT_SNIFF_DEST]}
                  onChange={(v) => set("sniffingDestOverride", v)}
                  disabled={sniffOff}
                />
              </Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <ListTextarea
                  label="Domains excluded"
                  ariaLabel="Sniffing domains excluded"
                  value={c.sniffingDomainsExcluded ?? []}
                  onChange={(v) => set("sniffingDomainsExcluded", v)}
                  placeholder={"courier.push.apple.com\nregexp:.*\\.local"}
                  error={err("sniffingDomainsExcluded")}
                  disabled={sniffOff}
                />
                <ListTextarea
                  label="IPs excluded"
                  ariaLabel="Sniffing IPs excluded"
                  value={c.sniffingIpsExcluded ?? []}
                  onChange={(v) => set("sniffingIpsExcluded", v)}
                  placeholder={"192.168.1.0/24\n2001:db8::/32"}
                  error={err("sniffingIpsExcluded")}
                  disabled={sniffOff}
                />
              </div>
            </div>
            <div className="space-y-3 rounded-lg border border-border/60 bg-background/50 p-3">
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Sockopt</h4>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Inbound stream socket options. Default keeps the node's fast sockopt; in Custom, Default on/off and blank numbers keep those defaults (Fast Open on, keepalive 30s / 15s, bbr).
                </p>
              </div>
              <Field label="Mode">
                <Select value={c.sockoptMode ?? "default"} onValueChange={(v) => set("sockoptMode", v as ConfigSockoptMode)}>
                  <SelectTrigger aria-label="Sockopt mode" className="bg-background sm:max-w-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SOCKOPT_MODES.map((m) => (
                      <SelectItem key={m} value={m}>
                        {SOCKOPT_MODE_LABEL[m]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              {customSockopt && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="TCP Fast Open">
                    <TriSelect
                      label="TCP Fast Open"
                      value={c.sockoptTcpFastOpen ?? "default"}
                      onChange={(v) => set("sockoptTcpFastOpen", v)}
                    />
                  </Field>
                  <Field label="Accept proxy protocol">
                    <TriSelect
                      label="Accept proxy protocol"
                      value={c.sockoptAcceptProxyProtocol ?? "default"}
                      onChange={(v) => set("sockoptAcceptProxyProtocol", v)}
                    />
                    {sharesFront(c) && (
                      <p className="text-xs text-muted-foreground">
                        Shared-front configs always keep acceptProxyProtocol on for the fallback.
                      </p>
                    )}
                  </Field>
                  <Field label="TCP congestion" error={err("sockoptTcpCongestion")}>
                    <Input
                      aria-label="TCP congestion"
                      value={c.sockoptTcpCongestion ?? ""}
                      onChange={(e) => set("sockoptTcpCongestion", e.target.value.trim().toLowerCase())}
                      placeholder={DEFAULT_CONGESTION}
                      className="bg-background font-mono"
                    />
                  </Field>
                  <Field label="Keepalive idle (s)" error={err("sockoptTcpKeepAliveIdle")}>
                    <Input
                      aria-label="TCP keepalive idle"
                      type="number"
                      min={-1}
                      max={86400}
                      value={c.sockoptTcpKeepAliveIdle ?? ""}
                      onChange={(e) => set("sockoptTcpKeepAliveIdle", e.target.value === "" ? null : Number(e.target.value))}
                      placeholder="30 (node default)"
                      className="bg-background font-mono"
                    />
                  </Field>
                  <Field label="Keepalive interval (s)" error={err("sockoptTcpKeepAliveInterval")}>
                    <Input
                      aria-label="TCP keepalive interval"
                      type="number"
                      min={-1}
                      max={86400}
                      value={c.sockoptTcpKeepAliveInterval ?? ""}
                      onChange={(e) => set("sockoptTcpKeepAliveInterval", e.target.value === "" ? null : Number(e.target.value))}
                      placeholder="15 (node default)"
                      className="bg-background font-mono"
                    />
                  </Field>
                  <Field label="Window clamp" error={err("sockoptTcpWindowClamp")}>
                    <Input
                      aria-label="TCP window clamp"
                      type="number"
                      min={0}
                      max={1048576}
                      value={c.sockoptTcpWindowClamp ?? ""}
                      onChange={(e) => set("sockoptTcpWindowClamp", e.target.value === "" ? null : Number(e.target.value))}
                      placeholder="Blank = node default"
                      className="bg-background font-mono"
                    />
                  </Field>
                  <Field label="User timeout (ms)" error={err("sockoptTcpUserTimeout")}>
                    <Input
                      aria-label="TCP user timeout"
                      type="number"
                      min={0}
                      max={3600000}
                      value={c.sockoptTcpUserTimeout ?? ""}
                      onChange={(e) => set("sockoptTcpUserTimeout", e.target.value === "" ? null : Number(e.target.value))}
                      placeholder="Blank = node default"
                      className="bg-background font-mono"
                    />
                  </Field>
                </div>
              )}
            </div>
            <div className="space-y-3 rounded-lg border border-border/60 bg-background/50 p-3">
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Port allocation</h4>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Inbound allocate: binding strategy by client IP and port, refreshed every N minutes. Default emits nothing. Current Xray releases dropped inbound allocate; use this only with an older pinned core.
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Strategy">
                  <Select
                    value={c.allocateStrategy ?? "default"}
                    onValueChange={(v) => set("allocateStrategy", v as ConfigAllocateStrategy)}
                  >
                    <SelectTrigger aria-label="Allocate strategy" className="bg-background">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ALLOCATE_STRATEGIES.map((m) => (
                        <SelectItem key={m} value={m}>
                          {ALLOCATE_STRATEGY_LABEL[m]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                {allocateOn && (
                  <>
                    <Field label="Refresh (minutes)" error={err("allocateRefresh")}>
                      <Input
                        aria-label="Allocate refresh minutes"
                        type="number"
                        min={1}
                        max={1440}
                        value={c.allocateRefresh ?? ""}
                        onChange={(e) => set("allocateRefresh", e.target.value === "" ? null : Number(e.target.value))}
                        placeholder="Xray default 5"
                        className="bg-background font-mono"
                      />
                    </Field>
                    <Field label="Concurrency" error={err("allocateConcurrency")}>
                      <Input
                        aria-label="Allocate concurrency"
                        type="number"
                        min={1}
                        max={1024}
                        value={c.allocateConcurrency ?? ""}
                        onChange={(e) => set("allocateConcurrency", e.target.value === "" ? null : Number(e.target.value))}
                        placeholder="Xray default 3"
                        className="bg-background font-mono"
                      />
                    </Field>
                  </>
                )}
              </div>
            </div>
          </section>

          {c.transport !== "xhttp" ? (
            <section className="space-y-4 rounded-xl border border-border/70 bg-muted/10 p-4">
              <div>
                <h3 className="text-sm font-semibold">Client mux (outbound)</h3>
                <p className="text-xs text-muted-foreground">
                  Classic Xray mux.cool is client-side only, so it is not written into the inbound. On/Off adds smux to generated Clash/Mihomo and sing-box profiles; Default omits it.
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Mux mode">
                  <Select value={c.muxMode ?? "default"} onValueChange={(v) => set("muxMode", v as FeatureToggle)}>
                    <SelectTrigger aria-label="Client mux mode" className="bg-background">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {FEATURE_TOGGLES.map((m) => (
                        <SelectItem key={m} value={m}>
                          {FEATURE_TOGGLE_LABEL[m]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                {c.muxMode === "on" && (
                  <Field label="Mux concurrency" error={err("muxConcurrency")}>
                    <Input
                      aria-label="Client mux concurrency"
                      type="number"
                      min={1}
                      max={MUX_MAX_CONCURRENCY}
                      value={c.muxConcurrency ?? ""}
                      onChange={(e) => set("muxConcurrency", e.target.value === "" ? null : Number(e.target.value))}
                      placeholder={`Default (${DEFAULT_MUX_CONCURRENCY})`}
                      className="bg-background font-mono"
                    />
                  </Field>
                )}
              </div>
            </section>
          ) : xmuxAvailable ? (
            <section className="space-y-4 rounded-xl border border-border/70 bg-muted/10 p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold">XHTTP XMUX</h3>
                  <p className="text-xs text-muted-foreground">
                    XHTTP multiplexes streams itself and rejects classic mux.cool. On sends an <code className="font-mono">extra.xmux</code> payload on VLESS/Trojan share links; Clash/sing-box profiles do not carry it. Default omits it.
                  </p>
                </div>
                <Switch
                  checked={xmuxOn}
                  onCheckedChange={(v) => set("xmuxMode", v ? "on" : "default")}
                  aria-label="XHTTP XMUX override"
                />
              </div>
              {xmuxOn && (
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="maxConcurrency" error={err("xmuxMaxConcurrency")}>
                    <Input aria-label="XMUX maxConcurrency" value={c.xmuxMaxConcurrency ?? XMUX_DEFAULTS.maxConcurrency} onChange={(e) => set("xmuxMaxConcurrency", e.target.value.trim())} placeholder={XMUX_DEFAULTS.maxConcurrency} className="bg-background font-mono" />
                  </Field>
                  <Field label="maxConnections" error={err("xmuxMaxConnections")}>
                    <Input aria-label="XMUX maxConnections" value={c.xmuxMaxConnections ?? XMUX_DEFAULTS.maxConnections} onChange={(e) => set("xmuxMaxConnections", e.target.value.trim())} placeholder={XMUX_DEFAULTS.maxConnections} className="bg-background font-mono" />
                  </Field>
                  <Field label="cMaxReuseTimes" error={err("xmuxCMaxReuseTimes")}>
                    <Input aria-label="XMUX cMaxReuseTimes" value={c.xmuxCMaxReuseTimes ?? XMUX_DEFAULTS.cMaxReuseTimes} onChange={(e) => set("xmuxCMaxReuseTimes", e.target.value.trim())} placeholder={XMUX_DEFAULTS.cMaxReuseTimes} className="bg-background font-mono" />
                  </Field>
                  <Field label="hMaxRequestTimes" error={err("xmuxHMaxRequestTimes")}>
                    <Input aria-label="XMUX hMaxRequestTimes" value={c.xmuxHMaxRequestTimes ?? XMUX_DEFAULTS.hMaxRequestTimes} onChange={(e) => set("xmuxHMaxRequestTimes", e.target.value.trim())} placeholder={XMUX_DEFAULTS.hMaxRequestTimes} className="bg-background font-mono" />
                  </Field>
                  <Field label="hMaxReusableSecs" error={err("xmuxHMaxReusableSecs")}>
                    <Input aria-label="XMUX hMaxReusableSecs" value={c.xmuxHMaxReusableSecs ?? XMUX_DEFAULTS.hMaxReusableSecs} onChange={(e) => set("xmuxHMaxReusableSecs", e.target.value.trim())} placeholder={XMUX_DEFAULTS.hMaxReusableSecs} className="bg-background font-mono" />
                  </Field>
                  <Field label="hKeepAlivePeriod (s)" error={err("xmuxHKeepAlivePeriod")}>
                    <Input
                      aria-label="XMUX hKeepAlivePeriod"
                      type="number"
                      min={-1}
                      max={86400}
                      value={c.xmuxHKeepAlivePeriod ?? XMUX_DEFAULTS.hKeepAlivePeriod}
                      onChange={(e) => set("xmuxHKeepAlivePeriod", e.target.value === "" ? null : Number(e.target.value))}
                      placeholder={String(XMUX_DEFAULTS.hKeepAlivePeriod)}
                      className="bg-background font-mono"
                    />
                  </Field>
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                Numbers or ranges (e.g. 16-32). All six values are sent when enabled; hKeepAlivePeriod -1 disables keepalive.
              </p>
            </section>
          ) : (
            <section className="space-y-2 rounded-xl border border-border/70 bg-muted/10 p-4">
              <h3 className="text-sm font-semibold">XHTTP XMUX</h3>
              <p className="text-xs text-muted-foreground">
                VMess share links have no extra parameter, so XMUX cannot be delivered through this config's subscription link.
              </p>
            </section>
          )}

          {reality && (
              <section className="space-y-4 rounded-xl border border-primary/25 bg-primary/5 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold">REALITY camouflage</h3>
                    <p className="text-xs text-muted-foreground">The destination is checked from this node before saving.</p>
                  </div>
                  <div className="flex gap-2">
                    <Button type="button" size="sm" variant="outline" onClick={useCloudflare}>Use Cloudflare domain</Button>
                    <Button type="button" size="sm" variant="ghost" className="gap-1" onClick={resetReality} disabled={!c.realityDefaultDest}>
                      <RotateCcw className="h-3.5 w-3.5" /> Reset to default
                    </Button>
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Dest (host:port)" error={err("realityDest")}>
                    <Input aria-label="REALITY dest" value={c.realityDest ?? ""} onChange={(e) => { set("realityDest", e.target.value.trim().toLowerCase()); setDestError(""); }} className="font-mono" />
                    {destError && <p className="text-xs text-destructive">{destError}</p>}
                  </Field>
                  <Field label="serverNames (comma separated)" error={err("realityServerNames")}>
                    <Input
                      aria-label="REALITY serverNames"
                      value={(c.realityServerNames ?? []).join(", ")}
                      onChange={(e) => set("realityServerNames", e.target.value.split(/[,\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))}
                      className="font-mono"
                    />
                  </Field>
                </div>
                <p className="rounded-lg border border-border/60 bg-background/50 px-3 py-2 text-xs text-muted-foreground">
                  Private keys, public keys and short IDs are not editable here. Existing values are preserved when you save.
                </p>
              </section>
          )}
          {others.length > 0 && (
            <section className="space-y-3 rounded-xl border border-border/70 bg-muted/10 p-4">
              <div className="flex items-center justify-between">
                <Label>Live on nodes</Label>
                <Button type="button" size="sm" variant="ghost" onClick={() => setTargets(targets.length === others.length ? [] : others.map((n) => n.id))}>
                  {targets.length === others.length ? "Clear" : "All nodes"}
                </Button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {others.map((n) => (
                  <label key={n.id} className="flex items-center gap-2 text-sm">
                    <Checkbox checked={targets.includes(n.id)} onCheckedChange={(v) => setTargets((t) => (v ? [...t, n.id] : t.filter((x) => x !== n.id)))} />
                    <span className="font-mono text-xs">{n.id}</span>
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">Tick a node to add this config there, untick to remove it. Edits update every ticked node; each node uses its own VPN domain.</p>
            </section>
          )}
        </div>
        <DialogFooter className="sticky bottom-0 border-t border-border/70 bg-popover px-6 py-4">
          <div className="mr-auto text-xs text-muted-foreground">
            {row.id} · port {c.port || "—"} · {c.enabled ? "enabled" : "disabled"}
          </div>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={saving}>{saving ? "Saving…" : isNew ? "Add config" : "Save changes"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
