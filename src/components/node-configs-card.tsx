import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Clock, Copy, Info, KeyRound, Layers, Pencil, Plus, RotateCcw, Trash2, XCircle } from "lucide-react";
import { toast } from "@/lib/toast";
import { SectionCard } from "@/components/patterns/section-card";
import { EmptyState } from "@/components/patterns/empty-state";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ProtocolBadge } from "@/components/ui/protocol-badge";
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
import { api, req, type Account } from "@/lib/api";
import { RESERVED_PORTS } from "@/lib/node-configs";
import { scopeAllowsNode } from "@/lib/account-node-scope-store";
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
  GLOBAL_CONFIG_SCOPE,
  PROFILE_SECRET_STORED,
  CONFIG_TRANSPORTS,
  DEFAULT_CONGESTION,
  DEFAULT_MUX_CONCURRENCY,
  DEFAULT_SNIFF_DEST,
  DOMAIN_STRATEGIES,
  FEATURE_TOGGLES,
  FEATURE_TOGGLE_LABEL,
  FINGERPRINTS,
  MUX_MAX_CONCURRENCY,
  REALITY_TRANSPORTS,
  SECURITY_LABEL,
  SNIFF_PROTOCOLS,
  SOCKOPT_MODES,
  SOCKOPT_MODE_LABEL,
  TLS_CURVE_OPTIONS,
  TPROXY_MODES,
  TRANSPORT_LABEL,
  XHTTP_MODES,
  XHTTP_MODE_LABEL,
  XMUX_DEFAULTS,
  configLabel,
  changedConfigFields,
  mergeGlobalProfile,
  normalizeConfig,
  generatedConfigPath,
  realityTcpSpiderPath,
  effectiveSni,
  globalProfileTargets,
  newConfigId,
  newShortId,
  portOptions,
  isFrontendPort,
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
  accountConfigIds,
  accountsUsingConfig,
  allNodeConfigs,
  deleteNodeConfig,
  listNodeConfigs,
  ownNodeConfigs,
  saveNodeConfig,
  saveNodeConfigs,
  setAccountConfigIds,
  resetNodeConfigOverrides,
  useNodeConfigsVersion,
} from "@/lib/node-configs-store";
import { changedTransportPaths, parseTransportObjects, transportObjectLimit, transportSchema } from "@/lib/xray-transport-options";
import { syncFleetToAgent } from "@/lib/fleet-sub-sync";
import { copyForNode, mergeLinkedProfile } from "@/lib/config-sync";
import { ProfileCertificate } from "@/components/profile-certificate";
import { XraySettingControls } from "@/components/xray-setting-controls";
import type { TrafficShape } from "@/lib/global-xray-settings";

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

async function checkNodeProfile(node: NodeRow, payload: Record<string, unknown>) {
  if (!node.isMaster && node.id !== "local-01") {
    const result = await nodeRpc(node, "xray.profile_check", payload);
    return { ...result, data: result.data?.node ?? result.data };
  }
  try {
    const data = await req<{ ok?: boolean; error?: string; ready?: boolean; errors?: string[]; routes?: { match: string; target: string }[]; port?: number }>(
      "/xray/profile-check", { method: "POST", body: JSON.stringify(payload) });
    return { ok: data.ok === true, detail: data.error || "Local node validation failed", data };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : "Local node validation failed", data: undefined };
  }
}

async function requestProfileKey(node: NodeRow, kind: "vless" | "ech" | "mldsa65", publicName = "") {
  try {
    if (node.isMaster || node.id === "local-01") {
      const data = await req<Record<string, unknown> & { ok?: boolean; error?: string }>(`/xray/profile-keys/${kind}`, {
        method: "POST", body: JSON.stringify({ publicName }),
      });
      return { ok: data.ok === true, detail: data.error, data };
    }
    const result = await nodeRpc(node, kind === "vless" ? "xray.vlessenc" : "xray.profile_keys",
      kind === "vless" ? {} : { kind, publicName }, { timeoutMs: 25_000 });
    return { ...result, data: result.data?.node ?? result.data };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : "Key generation failed", data: undefined };
  }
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
    port: freePort(existing),
    path: generatedConfigPath("ws"),
    realitySpiderX: "/" + newShortId(),
    allowInsecure: false,
    enabled: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    alpn: "",
    fingerprint: "chrome",
    xhttpMode: "auto",
    headerHost: "",
    grpcMultiMode: true,
    vlessEncryption: "",
    vlessDecryption: "",
    vlessDisableFlow: false,
    vlessTestseed: [],
    tlsMaxVersion: "default",
    tlsCipherSuites: "",
    tlsMasterKeyLog: "",
    tlsCurvePreferences: [],
    tlsDisableSystemRoot: "default",
    realityMasterKeyLog: "",
    realityLimitFallbackUpload: null,
    realityLimitFallbackDownload: null,
    sniffingMode: "default",
    sniffingDestOverride: [...DEFAULT_SNIFF_DEST],
    sniffingMetadataOnly: "default",
    sniffingRouteOnly: "default",
    sniffingDomainsExcluded: [],
    sniffingIpsExcluded: [],
    sockoptMode: "default",
    sockoptTcpFastOpen: "default",
    sockoptTcpNoDelay: "default",
    sockoptTcpMptcp: "default",
    sockoptTcpCongestion: "",
    sockoptTcpKeepAliveIdle: null,
    sockoptTcpKeepAliveInterval: null,
    sockoptAcceptProxyProtocol: "default",
    sockoptTcpWindowClamp: null,
    sockoptTcpUserTimeout: null,
    sockoptTcpMaxSeg: null,
    sockoptMark: null,
    sockoptTproxy: "off",
    sockoptPenetrate: "default",
    sockoptV6Only: "default",
    sockoptInterface: "",
    sockoptDialerProxy: "",
    sockoptDomainStrategy: "",
    sockoptTrustedXForwardedFor: [],
    sockoptCustom: [],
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

function applyChange(row: NodeRow, global = false) {
  syncPolicyToNodes(global ? undefined : row.id);
  void syncFleetToAgent();
}

function stepForError(field: string): number {
  if (["name", "address", "port", "path", "transport"].includes(field)) return 0;
  if (field === "host" || field === "sni" || /^(tls|ech|reality|vless)/.test(field)) return 1;
  return 2;
}

function useNodeBeat(nodeId: string, enabled = true) {
  return useQuery({
    queryKey: ["node-beat-configs", nodeId],
    enabled,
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

export function NodeConfigsCard({ row, global = false, initialHost, onInitialHostUsed }: {
  row: NodeRow; global?: boolean; initialHost?: string; onInitialHostUsed?: () => void;
}) {
  useNodeConfigsVersion();
  const scope = global ? GLOBAL_CONFIG_SCOPE : row.id;
  const configs = global ? ownNodeConfigs(scope) : listNodeConfigs(row.id, row.uuid);
  const beatQ = useNodeBeat(row.id, !global);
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
  const [editing, setEditing] = useState<NodeConfig | null>(() =>
    initialHost ? { ...blank(row, configs), address: initialHost, host: initialHost } : null);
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
    setEditing({ ...c, vlessEncryption: "", vlessDecryption: "", echMode: c.echMode === "node" ? "default" : c.echMode, echServerKey: "", realityMldsaSeed: "", realityMldsaVerify: "", id: newConfigId(), name, port, path, realitySpiderX: "/" + newShortId(), createdAt: Date.now(), updatedAt: Date.now() });
  };

  const toggle = async (c: NodeConfig, enabled: boolean) => {
    if (!(await saveNodeConfig({ ...c, enabled }))) {
      toast.error("Could not save the configuration on the panel");
      return;
    }
    applyChange(row, global);
    toast.success(`${c.name} ${enabled ? "enabled" : "disabled"}`, { important: true });
  };

  const affected = deleting ? accountsUsingConfig(deleting.id) : [];

  return (
    <SectionCard
      icon={Layers}
      title={global ? "Custom global profiles" : "Custom node profiles"}
      meta={
        <Button size="sm" className="gap-1" onClick={() => setEditing(global ? { ...blank(row, configs), nodeId: scope, host: "", port: 443 } : blank(row, configs))}>
          <Plus className="h-3.5 w-3.5" /> New profile
        </Button>
      }
    >
      {configs.length === 0 ? (
        <EmptyState
          inset
          icon={Layers}
          title={global ? "No global profiles yet" : "No node profiles yet"}
          description={global
            ? "Assign a global profile once to make it available on the account’s selected nodes."
            : "Create a profile on this node to override the fleet defaults for specific protocols."}
        />
      ) : (
        <div className="space-y-4">
        {CONFIG_PROTOCOLS.filter((p) => configs.some((c) => c.protocol === p)).map((proto) => (
        <div key={proto} className="space-y-1.5">
        <div><ProtocolBadge protocol={proto} size="xs" /></div>
        <div className="divide-y divide-border/60 rounded-lg border border-border/60">
          {configs.filter((c) => c.protocol === proto).map((c) => {
            const assigned = accountsUsingConfig(c.id);
            const users = c.fleetGlobal ? assigned.filter((id) => scopeAllowsNode(id, row.id, row)).length : assigned.length;
            const waitingForAssignment = c.fleetGlobal && c.enabled && !users;
            const st = applyStateFor(c, status, offline);
            return (
              <div key={c.id} className="space-y-1.5 px-3 py-2.5" data-testid={`config-row-${c.name}`}>
                <div className="flex flex-wrap items-center gap-3">
                  {!c.fleetGlobal && <Switch checked={c.enabled} onCheckedChange={(v) => void toggle(c, v)} aria-label={`Enable ${c.name}`} />}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold">{c.name}</div>
                    <div className="truncate font-mono text-xs text-muted-foreground">
                      {configLabel(c)} · :{c.port}
                      {c.path ? ` · ${c.path}` : ""}
                      {c.security === "tls" ? ` · SNI ${effectiveSni(c, global ? "" : row.vpnDomain || "") || "Node VPN domain"}` : ""}
                      {c.security === "reality" ? ` · ${c.realityDest}` : ""}
                    </div>
                  </div>
                  {c.fleetGlobal && <Badge variant="outline">Global</Badge>}
                  {c.groupId && <Badge variant="outline">Shared</Badge>}
                  <Badge variant="outline">{SECURITY_LABEL[c.security]}</Badge>
                  {global ? <Badge variant="outline">{!c.enabled ? "Disabled" : c.targetNodeIds === undefined ? "All nodes" : `${c.targetNodeIds.length} selected`}</Badge> : waitingForAssignment ? <Badge variant="outline">No assigned accounts</Badge> : <ApplyBadge state={st} />}
                  {!global && !waitingForAssignment && (st.kind === "pending" || st.kind === "failed") && (
                    <Button size="icon" variant="ghost" aria-label={`Retry applying ${c.name}`} disabled={retrying} onClick={() => void retry()}>
                      <RotateCcw className={`h-3.5 w-3.5 ${retrying ? "animate-spin" : ""}`} />
                    </Button>
                  )}
                  <Badge variant="outline">{users} account{users === 1 ? "" : "s"}</Badge>
                  {c.fleetGlobal && (
                    <Button size="sm" variant="ghost" onClick={() => setEditing(c)}>
                      <Pencil className="mr-1 h-3.5 w-3.5" /> {c.localOverrides?.length ? "Edit overrides" : "Override on node"}
                    </Button>
                  )}
                  {!c.fleetGlobal && <>
                  <Button size="icon" variant="ghost" aria-label={`Edit ${c.name}`} onClick={() => setEditing(c)}>
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button size="icon" variant="ghost" aria-label={`Duplicate ${c.name}`} onClick={() => duplicate(c)}>
                    <Copy className="h-3.5 w-3.5" />
                  </Button>
                  <Button size="icon" variant="ghost" aria-label={`Delete ${c.name}`} className="text-destructive" onClick={() => setDeleting(c)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                  </>}
                </div>
                {c.groupId && (
                  <p className="pl-12 font-mono text-xs text-muted-foreground">
                    Configured on: {[row.id, ...Object.entries(allNodeConfigs()).filter(([nid, rows]) => nid !== row.id && rows.some((x) => x.groupId === c.groupId)).map(([nid]) => nid)].join(", ")}
                  </p>
                )}
                {!global && st.kind === "failed" && st.error && <p className="pl-12 text-xs text-destructive">{st.error}</p>}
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
          assignmentAccounts={initialHost ? accountsQ.data : undefined}
          onClose={() => { setEditing(null); if (initialHost) onInitialHostUsed?.(); }}
          onSaved={() => { setEditing(null); if (initialHost) onInitialHostUsed?.(); }}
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
                if (!(await deleteNodeConfig(scope, deleting.id))) {
                  toast.error("Could not finish deleting the configuration");
                  return;
                }
                applyChange(row, global);
                toast.success(`${deleting.name} deleted`, { important: true });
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

function ShapeInput({ label, value, onChange, error }: {
  label: string;
  value: TrafficShape | null | undefined;
  onChange: (next: TrafficShape | null) => void;
  error?: React.ReactNode;
}) {
  const enabled = value != null;
  const row = value ?? { afterBytes: 1048576, bytesPerSec: 1048576, burstBytesPerSec: 2097152 };
  const update = (key: keyof TrafficShape, raw: string) =>
    onChange({ ...row, [key]: Math.max(0, Math.floor(Number(raw) || 0)) });
  return (
    <div className="space-y-2 rounded-lg border border-border/60 bg-background/50 p-3">
      <label className="flex items-center gap-2 text-xs font-medium">
        <Switch checked={enabled} onCheckedChange={(on) => onChange(on ? row : null)} aria-label={label} />
        {label}
      </label>
      {enabled && (
        <div className="grid gap-2 sm:grid-cols-3">
          <Field label="After bytes">
            <Input type="number" min={0} max={1000000000000} value={row.afterBytes}
              onChange={(event) => update("afterBytes", event.target.value)} className="bg-background font-mono" />
          </Field>
          <Field label="Bytes / sec">
            <Input type="number" min={1} max={100000000000} value={row.bytesPerSec}
              onChange={(event) => update("bytesPerSec", event.target.value)} className="bg-background font-mono" />
          </Field>
          <Field label="Burst / sec">
            <Input type="number" min={1} max={100000000000} value={row.burstBytesPerSec}
              onChange={(event) => update("burstBytesPerSec", event.target.value)} className="bg-background font-mono" />
          </Field>
        </div>
      )}
      {error}
    </div>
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
  assignmentAccounts,
  onClose,
  onSaved,
}: {
  row: NodeRow;
  initial: NodeConfig;
  siblings: NodeConfig[];
  assignmentAccounts?: Account[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [c, setC] = useState<NodeConfig>(initial);
  const [assignmentId, setAssignmentId] = useState("");
  const eligibleAccounts = assignmentAccounts?.filter((account) =>
    account.protocol === c.protocol && !account.cdnOnly && scopeAllowsNode(account, row.id, row)) ?? [];
  const selectedAccount = eligibleAccounts.find((account) => account.id === assignmentId);
  const [transportJson, setTransportJson] = useState(() => JSON.stringify(initial.advancedTransport ?? {}, null, 2));
  const [transportJsonError, setTransportJsonError] = useState("");
  const [sockoptJson, setSockoptJson] = useState(() => JSON.stringify(initial.sockoptCustom ?? [], null, 2));
  const [sockoptJsonError, setSockoptJsonError] = useState("");
  const editSockoptJson = (value: string) => {
    setSockoptJson(value);
    try {
      const parsed = JSON.parse(value || "[]");
      if (!Array.isArray(parsed)) throw new Error("Custom sockopt must be a JSON array");
      set("sockoptCustom", parsed);
      setSockoptJsonError("");
    } catch (error) {
      setSockoptJsonError(error instanceof Error ? error.message : "Invalid custom sockopt JSON");
    }
  };
  const editTransportJson = (value: string) => {
    setTransportJson(value);
    try {
      const parsed = parseTransportObjects(value.trim() ? JSON.parse(value) : {}, c.transport);
      setC((profile) => ({ ...profile, advancedTransport: parsed }));
      setTransportJsonError("");
    } catch (error) {
      setTransportJsonError(error instanceof SyntaxError ? "Enter valid JSON" : (error as Error).message);
    }
  };
  const global = initial.nodeId === GLOBAL_CONFIG_SCOPE;
  const localOverride = initial.fleetGlobal === true;
  const globalProfiles = ownNodeConfigs(GLOBAL_CONFIG_SCOPE);
  const template = localOverride ? globalProfiles.find((profile) => profile.id === initial.id) : undefined;
  const fleet = useNodes();
  const deployableNodes = fleet.filter((node) => node.status !== "disabled");
  const selectedNodes = global ? deployableNodes.filter((node) => globalProfileTargets(c, node.id, node.uuid)) : [row];
  const nodeRef = (node: NodeRow) => node.uuid || node.id;
  const [step, setStep] = useState(0);
  const editorBody = useRef<HTMLDivElement>(null);
  const goToStep = (index: number) => {
    setStep(index);
    editorBody.current?.scrollTo({ top: 0 });
  };
  const [generationNode, setGenerationNode] = useState("");
  const [encOn, setEncOn] = useState(() => !!(initial.vlessEncryption || initial.vlessDecryption));
  const [generatingEnc, setGeneratingEnc] = useState(false);
  const [generatingKey, setGeneratingKey] = useState(false);
  const [echPublicName, setEchPublicName] = useState("");
  const generationNodes = selectedNodes.filter((node) => node.isMaster || node.id === "local-01" || liveStatus(node) === "online");
  const generationSource = generationNodes.find((node) => node.id === generationNode) ?? generationNodes[0];
  const generationPicker = global && generationNodes.length > 1 && (
    <Select value={generationSource?.id} onValueChange={setGenerationNode}>
      <SelectTrigger className="w-full sm:w-56" aria-label="Key generation node"><SelectValue placeholder="Choose an online node" /></SelectTrigger>
      <SelectContent>{generationNodes.map((node) =>
        <SelectItem key={node.id} value={node.id}>{node.id}</SelectItem>,
      )}</SelectContent>
    </Select>
  );
  const generateProfileKey = async (kind: "ech" | "mldsa65") => {
    if (!generationSource) return;
    setGeneratingKey(true);
    try {
      const res = await requestProfileKey(generationSource, kind, echPublicName);
      const pair = (res.data ?? {}) as {
        ok?: boolean; error?: string; publicConfig?: string; serverKey?: string; seed?: string; verify?: string;
      };
      if (!res.ok || pair.ok !== true) {
        toast.error(pair.error || res.detail || "Key generation failed");
        return;
      }
      if (kind === "ech" && pair.publicConfig && pair.serverKey) {
        setC((draft) => ({ ...draft, echMode: "node", echConfigList: pair.publicConfig, echServerKey: pair.serverKey }));
      } else if (kind === "mldsa65" && pair.seed && pair.verify) {
        setC((draft) => ({ ...draft, realityMldsaSeed: pair.seed, realityMldsaVerify: pair.verify }));
      } else {
        toast.error("Xray returned an incomplete key pair");
        return;
      }
      toast.success("Pair generated. Save the profile to apply it.", { important: true });
    } finally {
      setGeneratingKey(false);
    }
  };
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState(false);
  const generateEnc = async () => {
    const source = generationSource;
    if (!source) return;
    setGeneratingEnc(true);
    try {
      const r = await requestProfileKey(source, "vless");
      if (!r.ok) {
        toast.error(r.detail || "Could not generate an encryption pair on this node");
        return;
      }
      const body = (r.data ?? {}) as {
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
      toast.success(`Generated ${picked.label || "VLESS"} encryption on ${source.id}`, { important: true });
    } finally {
      setGeneratingEnc(false);
    }
  };
  const [customPort, setCustomPort] = useState(() => !portOptions(initial.security).includes(initial.port));
  const [confirmedFrontendPort, setConfirmedFrontendPort] = useState<number | null>(() => isFrontendPort(initial.port) && siblings.some((profile) => profile.id === initial.id) ? initial.port : null);
  const [nodePortChoices, setNodePortChoices] = useState<Record<string, string>>({});
  const [routeCheck, setRouteCheck] = useState<{ version: string; rows: Array<{ nodeId: string; port: number; direct: boolean; errors: string[]; routes: Array<{ match: string; target: string }> }> } | null>(null);
  const [checkingRoutes, setCheckingRoutes] = useState(false);
  const [portFloor, setPortFloor] = useState("");
  const [findingPort, setFindingPort] = useState(false);
  const [destError, setDestError] = useState("");
  const set = <K extends keyof NodeConfig>(k: K, v: NodeConfig[K]) => setC((p) => ({ ...p, [k]: v }));
  const errors: ConfigErrors = validateConfig(c, global ? siblings.filter((profile) =>
    c.targetNodeIds === undefined && profile.targetNodeIds === undefined ||
    selectedNodes.some((node) => globalProfileTargets(profile, node.id, node.uuid))) : siblings);
  const selectionError = global && c.enabled && !selectedNodes.length ? "Select at least one available node." : "";
  if (transportJsonError) errors.advancedTransport = transportJsonError;
  if (sockoptJsonError && (c.sockoptMode ?? "default") === "custom") errors.sockoptCustom = sockoptJsonError;
  if (encOn && c.vlessDecryption === PROFILE_SECRET_STORED && c.vlessEncryption !== initial.vlessEncryption) {
    errors.vlessDecryption = "Enter a matching server token or generate a new pair";
  }
  if (encOn && c.protocol === "vless" && !(c.vlessEncryption ?? "").trim() && !(c.vlessDecryption ?? "").trim()) {
    errors.vlessEncryption = "Enter both encryption tokens or turn encryption off";
  }
  const fleetConfigRows = global ? allNodeConfigs() : {};
  const fleetChanges: NodeConfig[] = [];
  const conflicts = global ? selectedNodes.flatMap((node) => {
    const stored = fleetConfigRows[node.id]?.find((profile) => profile.id === c.id && profile.localOverrides?.length);
    const effective = mergeGlobalProfile(node.id, c, stored);
    const choice = nodePortChoices[node.id];
    const local = listNodeConfigs(node.id, node.uuid);
    const original = effective.enabled ? validateConfig(effective, local) : {};
    const liveError = routeCheck?.rows.find((result) => result.nodeId === node.id && result.port === Number(choice || effective.port) &&
      result.direct === (effective.directFrontend === true))
      ?.errors.find((error) => /port \d+ is in use/i.test(error));
    if (choice === "skip" || choice) {
      const patched = { ...effective, ...(choice === "skip" ? { enabled: false } : { port: Number(choice) }) };
      const next = choice === "skip" ? {} : validateConfig(patched, local);
      if (choice !== "skip" && sharesFront(patched) && patched.port !== c.port) next.port = "Use a dedicated port for this override";
      if (!Object.keys(next).length) fleetChanges.push({ ...patched, localOverrides: [
        ...new Set<keyof NodeConfig>([...stored?.localOverrides ?? [], choice === "skip" ? "enabled" : "port"]),
      ] });
      return [{ node, message: Object.values(original)[0] || "Node port override", issue: Object.values(next)[0] || (choice !== "skip" ? liveError : undefined) }];
    }
    const issue = Object.values(original)[0] || liveError;
    return issue ? [{ node, message: issue, issue }] : [];
  }) : [];
  if (conflicts.some((conflict) => conflict.issue)) errors.port = "Resolve or skip the affected nodes before saving.";
  if (isFrontendPort(c.port) && confirmedFrontendPort !== c.port && !errors.port) errors.port = "Choose how this frontend port will be used.";
  const options = global ? [] : domainOptionsFor(row, c.security);
  const root = global ? "" : row.vpnDomain || "";
  const hostValue = c.host.trim().toLowerCase();
  const customNoCert = !global && c.security === "tls" && !!hostValue && !options.some((o) => o.domain === hostValue);
  const isNew = !siblings.some((s) => s.id === c.id);
  const reality = c.security === "reality";
  const ports = portOptions(c.security);
  const sniffOff = (c.sniffingMode ?? "default") === "off";
  const sockoptCustomOn = (c.sockoptMode ?? "default") === "custom";
  const allocateOn = (c.allocateStrategy ?? "default") !== "default";
  const xmuxAvailable = c.transport === "xhttp" && c.protocol !== "vmess";
  const xmuxOn = xmuxAvailable && c.xmuxMode === "on";
  const [targets, setTargets] = useState<string[]>(() =>
    [],
  );
  const others = global || localOverride ? [] : fleet.filter((n) => n.id !== row.id && !ownNodeConfigs(n.id).some((profile) => profile.groupId && profile.groupId === initial.groupId));
  const [syncLinked, setSyncLinked] = useState(false);
  const linked = !global && !localOverride && initial.groupId ? fleet.flatMap((node) => {
    if (node.id === row.id || node.status === "disabled") return [];
    const prior = ownNodeConfigs(node.id).find((profile) => profile.groupId === initial.groupId);
    return prior ? [{ node, prior }] : [];
  }) : [];
  const sharedChanges = syncLinked ? linked.flatMap(({ node, prior }) => {
    const profile = mergeLinkedProfile(initial, c, prior, fleet);
    return profile ? [{ node, profile }] : [];
  }) : [];
  const routeVersion = JSON.stringify([c, selectedNodes.map((node) => node.id), nodePortChoices, confirmedFrontendPort, targets, syncLinked,
    syncLinked ? linked.map(({ prior }) => [prior.nodeId, prior.id, prior.updatedAt]) : []]);

  useEffect(() => {
    if (reality && !(c.realityShortIds ?? []).length) set("realityShortIds", [newShortId(8), newShortId(4)]);
    if (reality && !c.realityDest) {
      setC((p) => ({ ...p, realityDest: CLOUDFLARE_REALITY.dest, realityServerNames: [...CLOUDFLARE_REALITY.serverNames] }));
    }
  }, [reality]);

  const changeSecurity = (sec: ConfigSecurity) => {
    if (sec === "reality" && !REALITY_TRANSPORTS.includes(c.transport)) {
      setTransportJson("{}");
      setTransportJsonError("");
    }
    setC((p) => {
      const next: NodeConfig = { ...p, security: sec };
      if (global && sec === "tls" && p.security !== "tls") {
        next.host = "";
        next.sni = "";
      }
      if (sec === "reality") {
        if (!REALITY_TRANSPORTS.includes(p.transport)) {
          next.transport = "tcp";
          next.advancedTransport = {};
          next.path = "";
        }
        next.port = portOptions(p.security).includes(p.port) ? freePort(siblings) : p.port;
        setCustomPort(true);
      } else {
        const opts = portOptions(sec);
        if (!customPort || p.security === "reality") {
          next.port = opts[0];
          setCustomPort(false);
        }
        const keep = domainOptionsFor(row, sec).some((o) => o.domain === p.host.trim().toLowerCase());
        if (!global && !keep && sec === "tls" && p.host && !p.host.includes(".")) next.host = root;
      }
      return next;
    });
  };

  const doSave = async () => {
    setSaving(true);
    if (!global && reality && (isNew || c.realityDest !== initial.realityDest) && !row.isMaster) {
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
    const normalized = normalizeConfig(base.nodeId, base) ?? base;
    const edited = new Set([...initial.localOverrides ?? [], ...changedConfigFields(initial, normalized)]);
    const mask = template ? changedConfigFields(template, normalized).filter((field) => edited.has(field)) : [];
    const transportEdits = changedTransportPaths(initial.advancedTransport, normalized.advancedTransport);
    const previousTransportEdits = initial.localTransportOverrides ??
      (initial.localOverrides?.includes("advancedTransport") && template
        ? changedTransportPaths(template.advancedTransport, initial.advancedTransport) : []);
    const editedTransportPaths = new Set([...previousTransportEdits, ...transportEdits]);
    const localTransportOverrides = template && template.transport === normalized.transport && mask.includes("advancedTransport")
      ? changedTransportPaths(template.advancedTransport, normalized.advancedTransport).filter((path) => editedTransportPaths.has(path))
      : undefined;
    const ok = localOverride
      ? template && (mask.length
        ? await saveNodeConfig({ ...normalized, localOverrides: mask, localTransportOverrides })
        : await resetNodeConfigOverrides(row.id, base.id))
      : await saveNodeConfigs([base, ...fleetChanges, ...sharedChanges.map(({ profile }) => profile)]);
    // Apply the config on THIS node too. It used to be pushed only to the
    // additional target nodes, so a freshly added config sat "Pending" on its
    // own node until some unrelated account/policy push happened to run.
    if (!ok) {
      toast.error("The panel did not confirm the save. Try again before applying it to other nodes.");
      setSaving(false);
      return;
    }
    if (selectedAccount) {
      try {
        const assigned = await setAccountConfigIds(selectedAccount, [...accountConfigIds(selectedAccount), base.id]);
        if (!assigned) throw new Error("Assignment was not confirmed");
        await syncFleetToAgent([selectedAccount], { merge: true, force: true });
      } catch {
        toast.warning("Profile saved. The account assignment could not be confirmed.");
      }
    }
    if (global) {
      for (const node of deployableNodes) {
        if (globalProfileTargets(base, node.id, node.uuid) || (!isNew && globalProfileTargets(initial, node.id, node.uuid))) {
          syncPolicyToNodes(node.id);
        }
      }
      void syncFleetToAgent();
    } else applyChange(row);
    for (const { node } of sharedChanges) syncPolicyToNodes(node.id);
    const skipped: string[] = [];
    for (const nid of targets) {
      const node = fleet.find((n) => n.id === nid);
      if (!node) continue;
      const list = listNodeConfigs(nid, node.uuid);
      const prev = list.find((x) => x.groupId === groupId);
      if (prev) continue;
      if (base.security === "tls" && !node.vpnDomain?.trim()) { skipped.push(nid); continue; }
      if (base.vlessDecryption || base.echMode === "node" || base.realityMldsaSeed) { skipped.push(nid); continue; }
      const copy = copyForNode(base, row, node);
      if (Object.keys(validateConfig(copy, list.filter((x) => x.id !== copy.id))).length) { skipped.push(nid); continue; }
      if (await saveNodeConfig(copy)) syncPolicyToNodes(nid);
      else skipped.push(nid);
    }
    if (skipped.length) toast.warning(`Could not copy to ${skipped.join(", ")}. Check the node VPN domain, managed keys, and name or port conflicts.`);
    setSaving(false);
    toast.success(global ? `${c.name.trim()} saved. Updating node assignments.` : `${c.name.trim()} saved on ${row.id}.`, { important: true });
    onSaved();
  };

  const save = async () => {
    setTouched(true);
    setDestError("");
    if (selectionError) {
      goToStep(3);
      toast.error(selectionError);
      return;
    }
    if (Object.keys(errors).length) {
      const conflict = conflicts.some((entry) => entry.issue);
      goToStep(conflict ? 3 : stepForError(Object.keys(errors)[0]));
      toast.error(conflict ? "Resolve the conflicts on the Nodes step." : Object.values(errors)[0] || "Check the profile fields");
      return;
    }
    const result = routeCheck?.version === routeVersion ? routeCheck.rows : await checkRoutes();
    if (!result || result.some((item) => item.errors.length)) return;
    await doSave().catch((error) => {
      setSaving(false);
      toast.error(error instanceof Error ? error.message : "Could not save this profile");
    });
  };

  const findPort = async () => {
    const minimum = Number(portFloor);
    if (findingPort || !Number.isInteger(minimum) || minimum < 1 || minimum >= 65535) return;
    const node = generationSource;
    if (!node) { toast.error("An online node is required to find an available port"); return; }
    setFindingPort(true);
    try {
      const taken = [...new Set([...RESERVED_PORTS, ...siblings.map((profile) => profile.port), ...listNodeConfigs(node.id, node.uuid).map((profile) => profile.port)])];
      const result = await checkNodeProfile(node, { findPortAbove: minimum, occupiedPorts: taken });
      if (!result.ok || !result.data?.port) {
        toast.error(result.detail || "No available port was confirmed");
        return;
      }
      const port = result.data.port;
      setCustomPort(true);
      setC((profile) => ({ ...profile, port, directFrontend: false }));
      toast.success(`Selected port ${port} on ${node.tag || node.id}`, { important: true });
    } finally {
      setFindingPort(false);
    }
  };

  const checkRoutes = async () => {
    setTouched(true);
    if (Object.keys(errors).length || selectionError || checkingRoutes || saving) return;
    setCheckingRoutes(true);
    const rows: NonNullable<typeof routeCheck>["rows"] = [];
    const tasks = [...selectedNodes.flatMap((node) => {
      const stored = fleetConfigRows[node.id]?.find((profile) => profile.id === c.id && profile.localOverrides?.length);
      const profile = global ? mergeGlobalProfile(node.id, c, fleetChanges.find((override) => override.nodeId === node.id) || stored) : c;
      return profile.enabled ? [{ node, profile }] : [];
    }), ...sharedChanges.filter(({ profile }) => profile.enabled)];
    try {
      let cursor = 0;
      await Promise.all(Array.from({ length: Math.min(tasks.length, 4) }, async () => {
        for (let task = tasks[cursor++]; task; task = tasks[cursor++]) {
          if (sharedChanges.some(({ node }) => node.id === task.node.id)) {
            const localErrors = Object.values(validateConfig(task.profile, listNodeConfigs(task.node.id, task.node.uuid).filter((profile) => profile.id !== task.profile.id)));
            if (localErrors.length) {
              rows.push({ nodeId: task.node.id, port: task.profile.port, direct: task.profile.directFrontend === true, errors: localErrors, routes: [] });
              continue;
            }
          }
          if (global && task.profile.security === "tls" && !task.profile.host && !task.node.vpnDomain?.trim()) {
            rows.push({ nodeId: task.node.id, port: task.profile.port, direct: task.profile.directFrontend === true,
              errors: ["Set this node’s TLS domain in Hosts or skip the node."], routes: [] });
            continue;
          }
          const result = await checkNodeProfile(task.node, { profile: task.profile });
          const reply = result.data;
          rows.push({
            nodeId: task.node.id, port: task.profile.port, direct: task.profile.directFrontend === true,
            errors: !result.ok ? [result.detail] : reply?.ready === true ? [] : reply?.errors?.length ? reply.errors : ["The node did not confirm validation."],
            routes: Array.isArray(reply?.routes) ? reply.routes : [],
          });
        }
      }));
      setRouteCheck({ version: routeVersion, rows: rows.sort((a, b) => a.nodeId.localeCompare(b.nodeId)) });
      return rows;
    } finally {
      setCheckingRoutes(false);
    }
  };

  const err = (k: keyof ConfigErrors) =>
    (touched || k === "name" || (k === "port" && !isFrontendPort(c.port)) || k === "path") && errors[k] ? <p className="text-xs text-destructive">{errors[k]}</p> : null;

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
  const editorSections = ["Connection", "Security", "Transport", "Nodes", "Review"];
  const busy = saving || checkingRoutes || generatingEnc || generatingKey || findingPort;
  const activeNodes = selectedNodes.filter((node) => nodePortChoices[node.id] !== "skip");

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="flex h-[min(820px,92dvh)] max-w-4xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 border-b border-border/70 bg-muted/20 px-4 py-5 pr-14 sm:px-6 sm:pr-14">
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle>{isNew ? (global ? "Add global profile" : `Add config on ${row.id}`) : `Edit ${initial.name}`}</DialogTitle>
            <ProtocolBadge protocol={c.protocol} size="sm" />
            <Badge variant="outline">{TRANSPORT_LABEL[c.transport]}</Badge>
            <Badge variant={reality ? "secondary" : "outline"}>{SECURITY_LABEL[c.security]}</Badge>
          </div>
          <DialogDescription>
            {global ? "Global scope" : row.tag || row.id} · Custom profile
          </DialogDescription>
          {localOverride && template && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              Only settings that differ from the global profile are saved on this node.
              <Button type="button" variant="outline" size="sm" disabled={saving || !initial.localOverrides?.length}
                onClick={async () => {
                  setSaving(true);
                  if (await resetNodeConfigOverrides(row.id, initial.id)) {
                    applyChange(row);
                    onSaved();
                  } else toast.error("Could not restore the global defaults");
                  setSaving(false);
                }}>Restore global defaults</Button>
            </div>
          )}
        </DialogHeader>
        <nav aria-label="Profile setup steps" className="grid shrink-0 grid-cols-5 gap-1 border-b border-border/70 bg-background/55 p-2 sm:px-5">
          {editorSections.map((label, index) => <Button key={label} type="button" size="sm"
            variant={index === step ? "secondary" : "ghost"} aria-current={index === step ? "step" : undefined}
            className="min-w-0 gap-1 rounded-lg px-1 text-xs sm:gap-2 sm:px-3" disabled={busy}
            onClick={() => goToStep(index)}>
            <span className="hidden size-5 shrink-0 place-items-center rounded-full border border-current/30 text-micro sm:grid">{index + 1}</span>
            <span className="truncate">{label}</span>
          </Button>)}
        </nav>
        <div ref={editorBody} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-4 sm:px-6">
          {step === 0 && <div className="space-y-4">
          <section className="space-y-4 rounded-xl border border-border/70 bg-muted/10 p-4">
            <div>
              <h3 className="text-sm font-semibold">Protocol</h3>
            </div>
            <Field label="Name" error={err("name")}>
              <Input aria-label="Config name" value={c.name} onChange={(e) => set("name", e.target.value)} placeholder="VLESS WS TLS Cloudflare" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Protocol">
                <Select
                  value={c.protocol}
                  onValueChange={(v) => {
                    const protocol = v as NodeConfig["protocol"];
                    if (protocol !== "vless") {
                      setEncOn(false);
                      setC((p) => ({ ...p, protocol, vlessEncryption: "", vlessDecryption: "" }));
                    } else set("protocol", protocol);
                  }}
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
                    setTransportJson(JSON.stringify(t === initial.transport ? initial.advancedTransport ?? {} : {}, null, 2));
                    setTransportJsonError("");
                    setC((p) => ({
                      ...p,
                      transport: t,
                      advancedTransport: t === initial.transport ? initial.advancedTransport : {},
                      path: t === initial.transport ? initial.path : generatedConfigPath(t),
                    }));
                  }}
                >
                  <SelectTrigger aria-label="Transport"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(reality ? REALITY_TRANSPORTS : CONFIG_TRANSPORTS).map((t) => <SelectItem key={t} value={t}>{TRANSPORT_LABEL[t]}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
            </div>
          </section>

          <section className="grid gap-4 rounded-xl border border-border/70 bg-muted/10 p-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <h3 className="text-sm font-semibold">Connection</h3>
              
            </div>
            <div className={c.transport === "tcp" && !reality ? "sm:col-span-2" : undefined}>
            <Field label="Dial address (optional)" error={err("address")}>
              <Input aria-label="Address" value={c.address} onChange={(e) => set("address", e.target.value)}
                placeholder={c.host || root || (global ? "Each node’s VPN domain" : "Server address")} className="font-mono" />
            </Field>
            </div>
            {c.transport !== "tcp" ? (
              <Field label={c.transport === "grpc" ? "Service name" : "Path"} error={err("path")}>
                <Input aria-label={c.transport === "grpc" ? "Service name" : "Path"} value={c.path} readOnly className="bg-muted/40 font-mono" />
              </Field>
            ) : reality && (
              <Field label="Spider path">
                <Input aria-label="Spider path" value={realityTcpSpiderPath(c.realitySpiderX)} readOnly className="bg-muted/40 font-mono" />
              </Field>
            )}
            <div className="sm:col-span-2">
            <Field label="Port" error={err("port")}>
              <div className="flex flex-wrap items-end gap-3">
              <div className="flex flex-1 gap-2">
                {ports.length > 0 && (
                  <Select
                    value={customPort ? "custom" : String(c.port)}
                    onValueChange={(v) => {
                      if (v === "custom") {
                        setCustomPort(true);
                        setC((previous) => ({ ...previous, port: freePort(siblings), directFrontend: false }));
                      } else {
                        setCustomPort(false);
                        setC((previous) => ({ ...previous, port: Number(v), directFrontend: false }));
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
                    onChange={(e) => setC((previous) => ({ ...previous, port: Number(e.target.value), directFrontend: false }))}
                    className="font-mono"
                  />
                )}
              </div>
              {isNew && <div className="flex min-w-0 grow flex-wrap items-end gap-2">
                <label className="min-w-36 flex-1 text-xs text-muted-foreground">
                  Find a port greater than
                  <Input type="number" min={1} max={65534} value={portFloor} onChange={(event) => setPortFloor(event.target.value)} placeholder="31000" />
                </label>
                <Button type="button" size="sm" variant="outline" onClick={() => void findPort()} disabled={findingPort || checkingRoutes || saving || !portFloor}>
                  {findingPort ? "Checking ports…" : "Find available port"}
                </Button>
              </div>}
              </div>
              {isFrontendPort(c.port) && (
                <div className="mt-3 space-y-3 rounded-lg border border-border bg-background/45 p-3 text-xs text-muted-foreground">
                  <p>Nginx serves port {c.port}. Shared forwarding keeps existing routes online. Exclusive use stops all Nginx routes on this port.</p>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" disabled={!sharesFront({ security: c.security, port: c.port })}
                      onClick={() => { set("directFrontend", false); setConfirmedFrontendPort(c.port); }}>
                      {confirmedFrontendPort === c.port && !c.directFrontend ? "Forwarding selected" : "Use shared forwarding"}
                    </Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => {
                      const renewal = c.port === 80 ? " HTTP certificate renewal on this port will also stop." : "";
                      if (!window.confirm(`Give Xray exclusive use of port ${c.port}? Nginx and SSH-over-WebSocket will stop serving this port on affected nodes until the profile is removed or disabled.${renewal}`)) return;
                      set("directFrontend", true);
                      setConfirmedFrontendPort(c.port);
                    }}>{c.directFrontend ? "Exclusive Xray selected" : "Advanced · Give port to Xray"}</Button>
                  </div>
                </div>
              )}
            </Field>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-background/50 px-3 py-2.5 sm:col-span-2">
              <div>
                <Label className="font-medium">Include in subscriptions</Label>
                <p className="text-xs text-muted-foreground">Turn off to keep this profile available only in the panel.</p>
              </div>
              <Switch checked={c.publishInSubscription !== false} onCheckedChange={(v) => set("publishInSubscription", v)} aria-label="Include in subscriptions" />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border/70 bg-background/50 px-3 py-2.5 sm:col-span-2">
              <div>
                <Label className="font-medium">Enabled</Label>
                <p className="text-xs text-muted-foreground">Disabled configs are removed from subscriptions.</p>
              </div>
              <Switch checked={c.enabled} onCheckedChange={(v) => set("enabled", v)} aria-label="Enabled" />
            </div>
            {c.protocol === "vless" && (
              <div className="space-y-3 rounded-lg border border-border/60 bg-background/50 p-3 sm:col-span-2">
                <div>
                  <Label className="font-medium">VLESS flow &amp; testseed</Label>
                  <p className="text-xs text-muted-foreground">
                    XTLS Vision is offered on raw TCP TLS / REALITY listeners. Suppress flow removes it from this profile’s clients and links.
                  </p>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <Label>Suppress VLESS flow</Label>
                  <Switch
                    aria-label="Suppress VLESS flow"
                    checked={c.vlessDisableFlow === true}
                    onCheckedChange={(v) => set("vlessDisableFlow", v)}
                  />
                </div>
                <Field label="testseed (4 whole numbers; 2nd and 4th above zero)" error={err("vlessTestseed")}>
                  <div className="grid grid-cols-4 gap-2">
                    {[0, 1, 2, 3].map((index) => (
                      <Input
                        key={index}
                        aria-label={`VLESS testseed ${index + 1}`}
                        type="number"
                        min={0}
                        max={2147483647}
                        placeholder={String(index)}
                        className="bg-background font-mono"
                        value={(c.vlessTestseed ?? [])[index] ?? ""}
                        onChange={(event) => {
                          const next = [0, 1, 2, 3].map((slot) =>
                            slot === index ? Math.max(0, Math.floor(Number(event.target.value) || 0)) : Number((c.vlessTestseed ?? [])[slot] ?? 0),
                          );
                          set("vlessTestseed", event.target.value === "" && next.every((value) => value === 0) ? [] : next);
                        }}
                      />
                    ))}
                  </div>
                  <div className="mt-1 flex justify-end">
                    <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => set("vlessTestseed", [])}>Clear testseed</Button>
                  </div>
                </Field>
              </div>
            )}
          </section>

          </div>}
          {step === 1 && <div className="space-y-4">
            <section className="grid gap-4 rounded-xl border border-border/70 bg-card/60 p-4 sm:grid-cols-2">
              <Field label="Security">
                <Select value={c.security} onValueChange={(v) => changeSecurity(v as ConfigSecurity)}>
                  <SelectTrigger aria-label="Security"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="tls">TLS</SelectItem>
                    <SelectItem value="ntls">Non-TLS</SelectItem>
                    <SelectItem value="reality">REALITY</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
            {global && c.security === "tls" && <div className="rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm sm:col-span-2">
              <p className="font-medium">{c.host || c.sni ? "This profile has a shared TLS hostname override." : "Each selected node uses its own TLS domain and certificate."}</p>
              {(c.host || c.sni) && <Button type="button" variant="link" className="h-auto p-0 text-xs"
                onClick={() => setC((profile) => ({ ...profile, host: "", sni: "" }))}>Clear the saved shared TLS hostname</Button>}
            </div>}
            {(!global || c.security !== "tls" || !!c.host || !!c.sni) && <>
            {!reality && (
              <Field label="Relay host" error={err("host")}>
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
              <Field label="Relay host" error={err("host")}>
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
            </>}
            </section>
            {c.protocol === "trojan" && <p className="rounded-lg border bg-card/60 p-3 text-sm text-muted-foreground">
              Trojan uses the account credential and the transport security selected above.
            </p>}
              {c.protocol === "vmess" && (
                <Field label="VMess client cipher">
                  <Select value={c.vmessCipher || "auto"} onValueChange={(v) => set("vmessCipher", v as NodeConfig["vmessCipher"])}>
                    <SelectTrigger aria-label="VMess client cipher"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">Auto</SelectItem>
                      <SelectItem value="aes-128-gcm">AES-128-GCM</SelectItem>
                      <SelectItem value="chacha20-poly1305">ChaCha20-Poly1305</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
              )}
            {c.protocol === "vless" && (
              <div className="space-y-3 rounded-lg border border-border/60 bg-background/50 p-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <Label className="font-medium">VLESS post-quantum encryption</Label>
                    <p className="text-xs text-muted-foreground">
                      Generate a matching client and server pair with Xray or enter an existing pair. Enable this only for compatible clients.
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Switch
                      checked={encOn}
                      disabled={generatingEnc}
                      onCheckedChange={(v) => {
                        setEncOn(v);
                        if (!v) setC((p) => ({ ...p, vlessEncryption: "", vlessDecryption: "" }));
                      }}
                      aria-label="VLESS post-quantum encryption"
                    />
                  </div>
                </div>
                {encOn && (
                  <div className="flex flex-wrap items-center gap-2">
                    {generationPicker}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="gap-1"
                      disabled={generatingEnc || !generationSource}
                      onClick={() => void generateEnc()}
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      {generatingEnc ? "Generating…" : "Generate on " + (generationSource?.tag || generationSource?.id || "node")}
                    </Button>
                  </div>
                )}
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
                        type="password"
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
            {(c.security === "tls" || reality) && <section className="space-y-3 rounded-lg border bg-background/55 p-3">
              <h3 className="text-sm font-semibold">Transport security</h3>
              <div className="grid gap-3 sm:grid-cols-2">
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
              <div className="space-y-3 rounded-lg border border-border/70 bg-background/50 p-3 sm:col-span-2">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Minimum listener TLS" error={err("tlsMinVersion")}>
                    <Select value={c.tlsMinVersion || "default"} onValueChange={(v) => set("tlsMinVersion", v as NodeConfig["tlsMinVersion"])}>
                      <SelectTrigger aria-label="Minimum listener TLS"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="default">Default (TLS 1.2)</SelectItem>
                        <SelectItem value="1.2">TLS 1.2</SelectItem>
                        <SelectItem value="1.3">TLS 1.3</SelectItem>
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field label="Maximum listener TLS" error={err("tlsMaxVersion")}>
                    <Select value={c.tlsMaxVersion || "default"} onValueChange={(v) => set("tlsMaxVersion", v as NodeConfig["tlsMaxVersion"])}>
                      <SelectTrigger aria-label="Maximum listener TLS"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="default">Default (TLS 1.3)</SelectItem>
                        <SelectItem value="1.2">TLS 1.2</SelectItem>
                        <SelectItem value="1.3">TLS 1.3</SelectItem>
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field label="Reject unknown SNI">
                    <TriSelect label="Reject unknown SNI" value={c.tlsRejectUnknownSni ?? "default"} onChange={(v) => set("tlsRejectUnknownSni", v)} />
                  </Field>
                  <Field label="TLS cipher suites" error={err("tlsCipherSuites")}>
                    <Input aria-label="TLS cipher suites" className="bg-background font-mono" maxLength={2048}
                      placeholder="TLS1.2 cipher list (colon separated)"
                      value={c.tlsCipherSuites ?? ""} onChange={(e) => set("tlsCipherSuites", e.target.value.trim())} />
                  </Field>
                  <Field label="TLS master key log" error={err("tlsMasterKeyLog")}>
                    <Input aria-label="TLS master key log" className="bg-background font-mono" placeholder="/var/log/xray/tls-key.log"
                      value={c.tlsMasterKeyLog ?? ""} onChange={(e) => set("tlsMasterKeyLog", e.target.value.trim())} />
                  </Field>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="TLS session resumption">
                    <TriSelect label="TLS session resumption" value={c.tlsSessionResumption ?? "default"} onChange={(v) => set("tlsSessionResumption", v)} />
                  </Field>
                  <Field label="Client certificate pin" error={err("tlsCertificatePin")}>
                    <Input aria-label="Client certificate pin" className="font-mono" placeholder="SHA-256 in hex, separated by commas"
                      value={c.tlsCertificatePin ?? ""} onChange={(e) => set("tlsCertificatePin", e.target.value.trim())} />
                  </Field>
                  <Field label="Client: ignore system root CAs">
                    <TriSelect label="Client disable system root CAs" value={c.tlsDisableSystemRoot ?? "default"} onChange={(v) => set("tlsDisableSystemRoot", v)} />
                  </Field>
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label>TLS curve preferences</Label>
                    <div className="flex flex-wrap gap-2">
                      {TLS_CURVE_OPTIONS.map((curve) => {
                        const selected = (c.tlsCurvePreferences ?? []).includes(curve);
                        return (
                          <button key={curve} type="button"
                            onClick={() => set("tlsCurvePreferences", selected
                              ? (c.tlsCurvePreferences ?? []).filter((item) => item !== curve)
                              : [...(c.tlsCurvePreferences ?? []), curve])}
                            className={`rounded-md border px-2.5 py-1 font-mono text-xs ${selected ? "border-primary bg-primary/10 text-primary" : "border-border/60 text-muted-foreground"}`}>
                            {curve}
                          </button>
                        );
                      })}
                    </div>
                    {err("tlsCurvePreferences")}
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">Listener TLS controls apply to dedicated ports. The shared HTTPS frontend manages TLS on shared ports.</p>
                <Field label="Encrypted Client Hello (ECH)" error={err("echMode")}>
                  <Select value={c.echMode || "default"} onValueChange={(v) => set("echMode", v as NodeConfig["echMode"])}>
                    <SelectTrigger aria-label="Encrypted Client Hello"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="default">Default (off)</SelectItem>
                      <SelectItem value="off">Off</SelectItem>
                      <SelectItem value="edge">CDN terminates TLS</SelectItem>
                      <SelectItem value="node">Xray node terminates TLS</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
                {c.echMode === "node" && (
                  <div className="grid gap-2">
                    {generationPicker}
                    <div className="flex flex-wrap gap-2">
                      <Input className="min-w-48 flex-1" aria-label="ECH public hostname" placeholder="ECH public hostname"
                        value={echPublicName} onChange={(e) => setEchPublicName(e.target.value.trim().toLowerCase())} />
                      <Button type="button" variant="outline" disabled={generatingKey || !generationSource || !echPublicName}
                        onClick={() => void generateProfileKey("ech")}>Generate ECH pair</Button>
                    </div>
                  </div>
                )}
                {(c.echMode === "edge" || c.echMode === "node") && (
                  <Field label="Public ECH config" error={err("echConfigList")}>
                    <Input aria-label="Public ECH config" value={c.echConfigList ?? ""} className="font-mono" maxLength={2048}
                      onChange={(event) => setC((draft) => ({ ...draft, echConfigList: event.target.value.trim(), echServerKey: "" }))} />
                    <p className="text-xs text-muted-foreground">
                      {c.echMode === "edge" ? "Use the public config from the CDN that terminates TLS. The panel adds it to subscription links." : c.echServerKey ? "The managed ECH key is delivered when the profile is saved." : (
                        <>Install the Base64 server key from <code>xray tls ech</code> {global ? "on every serving node" : "on " + row.id}. Save it as <code className="break-all">/etc/autoscript/xray-ech/{c.id}.key</code> with root ownership and mode 0600.</>
                      )}
                    </p>
                  </Field>
                )}
              </div>
            )}
              </div>
            </section>}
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
                  <div className="space-y-2 sm:col-span-2">
                    <Label>REALITY post-quantum signature</Label>
                    <p className="text-xs text-muted-foreground">{c.realityMldsaSeed ? "ML-DSA-65 is enabled." : "ML-DSA-65 requires compatible clients and a suitable REALITY target certificate chain."}</p>
                    <div className="flex flex-wrap gap-2">
                      {generationPicker}
                      <Button type="button" variant="outline" disabled={generatingKey || !generationSource} onClick={() => void generateProfileKey("mldsa65")}>
                        {c.realityMldsaSeed ? "Regenerate ML-DSA-65 pair" : "Generate ML-DSA-65 pair"}
                      </Button>
                      {!!c.realityMldsaSeed && <Button type="button" variant="ghost" onClick={() => setC((draft) => ({ ...draft, realityMldsaSeed: "", realityMldsaVerify: "" }))}>Disable signature</Button>}
                    </div>
                  </div>
                  <Field label="Minimum REALITY client version" error={err("realityMinClientVersion")}>
                    <Input aria-label="Minimum REALITY client version" placeholder="Any" value={c.realityMinClientVersion ?? ""}
                      onChange={(e) => set("realityMinClientVersion", e.target.value.trim())} />
                  </Field>
                  <Field label="Maximum REALITY client version" error={err("realityMaxClientVersion")}>
                    <Input aria-label="Maximum REALITY client version" placeholder="Any" value={c.realityMaxClientVersion ?? ""}
                      onChange={(e) => set("realityMaxClientVersion", e.target.value.trim())} />
                  </Field>
                  <Field label="Maximum clock difference (ms)" error={err("realityMaxTimeDiff")}>
                    <Input type="number" min={0} max={300000} value={c.realityMaxTimeDiff ?? ""} placeholder="0 (off)"
                      aria-label="Maximum REALITY clock difference" onChange={(e) => set("realityMaxTimeDiff", e.target.value === "" ? null : Number(e.target.value))} />
                  </Field>
                  <Field label="REALITY master key log" error={err("realityMasterKeyLog")}>
                    <Input aria-label="REALITY master key log" className="bg-background font-mono" placeholder="/var/log/xray/reality-key.log"
                      value={c.realityMasterKeyLog ?? ""} onChange={(e) => set("realityMasterKeyLog", e.target.value.trim())} />
                  </Field>
                  <div className="space-y-2 sm:col-span-2">
                    <ShapeInput label="Limit fallback upload" value={c.realityLimitFallbackUpload}
                      onChange={(value) => set("realityLimitFallbackUpload", value)} error={err("realityLimitFallbackUpload")} />
                    <ShapeInput label="Limit fallback download" value={c.realityLimitFallbackDownload}
                      onChange={(value) => set("realityLimitFallbackDownload", value)} error={err("realityLimitFallbackDownload")} />
                  </div>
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
                  The node manages its REALITY X25519 key. Saving the profile preserves that key and its short IDs.
                </p>
              </section>
          )}
          {c.security === "tls" && !global && <ProfileCertificate node={row} global={global}
            hostname={c.sni || c.host} onUse={(name) => setC((profile) => ({ ...profile, sni: name }))} />}
          </div>}
          {step === 2 && <div className="space-y-4">
          <section className="space-y-4 rounded-xl border border-border/70 bg-muted/10 p-4">
            <div>
              <h3 className="text-sm font-semibold">Transport options</h3>
            </div>
            <section className="space-y-3 rounded-lg border border-border/60 bg-background/50 p-3">
              <h4 className="text-sm font-medium">Advanced Xray settings</h4>
              <div className="space-y-2">
                {c.transport === "tcp" && c.security !== "ntls" && !sharesFront(c) && (
                  <div className="flex flex-wrap gap-2">
                    {!c.advancedTransport?.shared?.finalmask && <Button type="button" size="sm" variant="outline"
                      disabled={!!transportJsonError} onClick={() => {
                        const options = c.advancedTransport ?? {};
                        const password = crypto.randomUUID().replaceAll("-", "");
                        editTransportJson(JSON.stringify({ ...options, shared: { ...options.shared, finalmask: {
                          tcp: [{ type: "sudoku", settings: { password, paddingMax: 16 } }],
                        } } }, null, 2));
                      }}>Add Sudoku mask</Button>}
                    {!c.advancedTransport?.outbound?.finalmask && <Button type="button" size="sm" variant="outline"
                      disabled={!!transportJsonError} onClick={() => {
                        const options = c.advancedTransport ?? {};
                        editTransportJson(JSON.stringify({ ...options, outbound: { ...options.outbound, finalmask: {
                          tcp: [{ type: "fragment", settings: { packets: "tlshello", lengths: ["10-20"], delays: ["10-20"] } }],
                        } } }, null, 2));
                      }}>Add client fragmentation</Button>}
                  </div>
                )}
                {c.protocol === "vless" && ["tcp", "ws", "xhttp"].includes(c.transport) && c.security !== "ntls" && !sharesFront(c) && (
                  <div className="space-y-2 rounded-lg border border-border/60 p-3">
                    <div className="flex items-center justify-between gap-3">
                      <Label>Reverse proxy</Label>
                      <Switch aria-label="Enable reverse proxy" disabled={!!transportJsonError} checked={!!c.advancedTransport?.inbound?.reverseProxy}
                        onCheckedChange={(enabled) => {
                          const options = c.advancedTransport ?? {};
                          const { reverseProxy: _old, ...incoming } = options.inbound ?? {};
                          const taken = new Set([c.port, ...siblings.flatMap((profile) => [
                            profile.port, (profile.advancedTransport?.inbound?.reverseProxy as { listenPort?: number } | undefined)?.listenPort,
                          ])]);
                          let listenPort = 20000;
                          while (taken.has(listenPort)) listenPort++;
                          const inbound = enabled ? { ...incoming, reverseProxy: { listenPort, targetHost: "localhost", targetPort: 8080 } } : incoming;
                          editTransportJson(JSON.stringify({ ...options, inbound }, null, 2));
                        }} />
                    </div>
                    <p className="text-xs text-muted-foreground">Set the target host and port in the JSON below. Assign one account per node. The entry is reachable from the node’s loopback address.</p>
                  </div>
                )}
                <p className="text-xs text-muted-foreground">
                  Shared fields apply to both ends. Inbound fields apply on the node. Outbound fields are included in Xray JSON exports.
                  Fields entered here take precedence over the transport controls below.
                </p>
                {!transportJsonError && <XraySettingControls transport={c.transport} security={c.security}
                  sharedFrontend={sharesFront(c)} value={c.advancedTransport ?? {}}
                  onChange={(value) => editTransportJson(JSON.stringify(value, null, 2))} />}
                <div className="space-y-2">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Raw transport JSON ({transportSchema[c.transport].settings})</h4>
                <Textarea aria-label="Advanced Xray transport JSON" value={transportJson} onChange={(event) => editTransportJson(event.target.value)}
                  maxLength={transportObjectLimit * 2} spellCheck={false} className="min-h-44 font-mono text-xs" />
                {errors.advancedTransport && <p className="text-xs text-destructive">{errors.advancedTransport}</p>}
                {c.transport === "tcp" && c.security !== "ntls" && c.protocol !== "vmess" && (
                  <div className="space-y-1 text-xs text-muted-foreground">
                    <p>Choose an enabled profile ID or enter an existing Nginx loopback port as <code>port</code>. Use one rule without match fields for the default route.</p>
                    {siblings.filter((profile) => profile.id !== c.id && profile.enabled && profile.security === "ntls" && !sharesFront(profile)).map((profile) => (
                      <div key={profile.id} className="flex flex-wrap gap-x-2">
                        <span>{profile.name}</span><code className="select-all">{profile.id}</code>
                      </div>
                    ))}
                  </div>
                )}
                {(["shared", "inbound", "outbound"] as const).map((direction) => {
                  const fields = Object.keys(transportSchema[c.transport][direction]);
                  return fields.length > 0 && <p key={direction} className="break-words text-xs text-muted-foreground"><code className="text-foreground">{direction}</code> · {fields.join(", ")}</p>;
                })}
                </div>
              </div>
            </section>
            <div className="grid gap-3 sm:grid-cols-2">
              {c.transport === "ws" && (
                <Field label="WebSocket heartbeat (seconds)" error={err("wsHeartbeatPeriod")}>
                  <Input aria-label="WebSocket heartbeat" type="number" min={0} max={600} placeholder="0 (off)" value={c.wsHeartbeatPeriod ?? ""}
                    onChange={(e) => set("wsHeartbeatPeriod", e.target.value === "" ? null : Number(e.target.value))} />
                </Field>
              )}
              {c.transport === "ws" && (
                <Field label="WebSocket early data (bytes)" error={err("wsEarlyData")}>
                  <Input type="number" min={0} max={8192} value={c.wsEarlyData ?? ""} placeholder="0 (off)"
                    aria-label="WebSocket early data" onChange={(e) => set("wsEarlyData", e.target.value === "" ? null : Number(e.target.value))} />
                  <p className="text-xs text-muted-foreground">Affects generated links and requires client and proxy support. The listener keeps its generated path.</p>
                </Field>
              )}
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
              {c.transport === "xhttp" && (
                <>
                  {(c.xhttpMode === "packet-up" || !c.xhttpMode || c.xhttpMode === "auto") && (
                    <Field label="Buffered upload posts (server)" error={err("xhttpBufferedPosts")}>
                      <Input type="number" min={1} max={512} placeholder="Xray default" value={c.xhttpBufferedPosts ?? ""}
                        aria-label="Buffered upload posts" onChange={(e) => set("xhttpBufferedPosts", e.target.value === "" ? null : Number(e.target.value))} />
                    </Field>
                  )}
                  <Field label="Header limit in bytes (server)" error={err("xhttpHeaderBytes")}>
                    <Input type="number" min={1024} max={1048576} placeholder="Xray default" value={c.xhttpHeaderBytes ?? ""}
                      aria-label="xHTTP header limit" onChange={(e) => set("xhttpHeaderBytes", e.target.value === "" ? null : Number(e.target.value))} />
                  </Field>
                  <Field label="Send SSE response header (server)">
                    <TriSelect label="Send SSE response header" value={c.xhttpSseHeader ?? "default"} onChange={(v) => set("xhttpSseHeader", v)} />
                  </Field>
                </>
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
                <Field label="gRPC client multi-stream">
                  <TriSelect label="gRPC client multi-stream" value={c.grpcClientMulti ?? "default"} onChange={(v) => set("grpcClientMulti", v)} />
                  <p className="text-xs text-muted-foreground">Default uses single-stream mode. Enable only for clients that support gRPC multi-stream.</p>
                </Field>
              )}
            </div>
          </section>

          <section className="space-y-4 rounded-xl border border-border/70 bg-muted/10 p-4">
            <h3 className="text-sm font-semibold">Sniffing, socket options, and allocation</h3>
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
              {sockoptCustomOn && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="TCP Fast Open">
                    <TriSelect
                      label="TCP Fast Open"
                      value={c.sockoptTcpFastOpen ?? "default"}
                      onChange={(v) => set("sockoptTcpFastOpen", v)}
                    />
                  </Field>
                  <Field label="TCP no-delay">
                    <TriSelect label="TCP no-delay" value={c.sockoptTcpNoDelay ?? "default"} onChange={(v) => set("sockoptTcpNoDelay", v)} />
                  </Field>
                  <Field label="Multipath TCP">
                    <TriSelect label="Multipath TCP" value={c.sockoptTcpMptcp ?? "default"} onChange={(v) => set("sockoptTcpMptcp", v)} />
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
                  <Field label="Penetrate">
                    <TriSelect label="Penetrate" value={c.sockoptPenetrate ?? "default"} onChange={(v) => set("sockoptPenetrate", v)} />
                  </Field>
                  <Field label="IPv6 only">
                    <TriSelect label="IPv6 only" value={c.sockoptV6Only ?? "default"} onChange={(v) => set("sockoptV6Only", v)} />
                  </Field>
                  <Field label="TPROXY mode">
                    <Select value={c.sockoptTproxy ?? "off"} onValueChange={(v) => set("sockoptTproxy", v as NodeConfig["sockoptTproxy"])}>
                      <SelectTrigger aria-label="TPROXY mode" className="bg-background"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {TPROXY_MODES.map((mode) => <SelectItem key={mode} value={mode}>{mode}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field label="Domain strategy">
                    <Select value={c.sockoptDomainStrategy || "default"} onValueChange={(v) => set("sockoptDomainStrategy", v === "default" ? "" : v)}>
                      <SelectTrigger aria-label="Sockopt domain strategy" className="bg-background"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="default">Default</SelectItem>
                        {DOMAIN_STRATEGIES.map((mode) => <SelectItem key={mode} value={mode}>{mode}</SelectItem>)}
                      </SelectContent>
                    </Select>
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
                  <Field label="TCP max segment" error={err("sockoptTcpMaxSeg")}>
                    <Input aria-label="TCP max segment" type="number" min={536} max={8960} value={c.sockoptTcpMaxSeg ?? ""}
                      onChange={(e) => set("sockoptTcpMaxSeg", e.target.value === "" ? null : Number(e.target.value))}
                      placeholder="Blank = Xray default" className="bg-background font-mono" />
                  </Field>
                  <Field label="SO_MARK" error={err("sockoptMark")}>
                    <Input aria-label="Socket mark" type="number" min={0} max={2147483647} value={c.sockoptMark ?? ""}
                      onChange={(e) => set("sockoptMark", e.target.value === "" ? null : Number(e.target.value))}
                      placeholder="Blank = off" className="bg-background font-mono" />
                  </Field>
                  <Field label="Network interface" error={err("sockoptInterface")}>
                    <Input aria-label="Network interface" value={c.sockoptInterface ?? ""} maxLength={64}
                      onChange={(e) => set("sockoptInterface", e.target.value.trim())} placeholder="eth0" className="bg-background font-mono" />
                  </Field>
                  <Field label="Dialer proxy tag" error={err("sockoptDialerProxy")}>
                    <Input aria-label="Dialer proxy" value={c.sockoptDialerProxy ?? ""} maxLength={64}
                      onChange={(e) => set("sockoptDialerProxy", e.target.value.trim())} placeholder="proxy-out" className="bg-background font-mono" />
                  </Field>
                  <div className="sm:col-span-2">
                    <ListTextarea
                      label="Trusted X-Forwarded-For proxies"
                      ariaLabel="Trusted X-Forwarded-For proxies"
                      value={c.sockoptTrustedXForwardedFor ?? []}
                      onChange={(v) => set("sockoptTrustedXForwardedFor", v)}
                      placeholder={"127.0.0.1\n10.0.0.0/8"}
                      error={err("sockoptTrustedXForwardedFor")}
                    />
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label>Custom socket options (JSON)</Label>
                    <Textarea aria-label="Custom socket options JSON" value={sockoptJson} onChange={(event) => editSockoptJson(event.target.value)}
                      spellCheck={false} className="min-h-28 bg-background font-mono text-xs"
                      placeholder={'[{"level":6,"opt":31,"type":"int","value":3}]'} />
                    {err("sockoptCustom")}
                  </div>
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
                {c.muxMode === "on" && c.protocol !== "trojan" && c.transport !== "grpc" && (
                  <>
                    <Field label="XUDP concurrency (Xray JSON)">
                      <Input aria-label="XUDP concurrency" type="number" min={0} max={MUX_MAX_CONCURRENCY}
                        value={c.xudpConcurrency ?? ""} placeholder="Xray default"
                        onChange={(event) => set("xudpConcurrency", event.target.value === "" ? null : event.target.valueAsNumber)} />
                    </Field>
                    {c.xudpConcurrency != null && <Field label="UDP port 443">
                      <Select value={c.xudpUdp443 ?? "reject"} onValueChange={(value) => set("xudpUdp443", value as NodeConfig["xudpUdp443"])}>
                        <SelectTrigger aria-label="UDP port 443"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="reject">Reject</SelectItem>
                          <SelectItem value="allow">Use XUDP</SelectItem>
                          <SelectItem value="skip">Send outside XUDP</SelectItem>
                        </SelectContent>
                      </Select>
                    </Field>}
                  </>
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

          </div>}
          {step === 3 && <div className="space-y-4">
            <section className="space-y-3 rounded-xl border border-border/70 bg-card/60 p-4">
              <h3 className="text-sm font-semibold">Deployment</h3>
              {global ? <>
                <Select value={c.targetNodeIds === undefined ? "all" : "selected"} onValueChange={(mode) =>
                  set("targetNodeIds", mode === "all" ? undefined : selectedNodes.map(nodeRef))}>
                  <SelectTrigger aria-label="Node deployment scope"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All nodes, including future nodes</SelectItem>
                    <SelectItem value="selected">Selected nodes only</SelectItem>
                  </SelectContent>
                </Select>
                {c.targetNodeIds !== undefined && <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">{selectedNodes.length} of {deployableNodes.length} selected</span>
                    <div className="flex gap-1">
                      <Button type="button" variant="ghost" size="sm" onClick={() => set("targetNodeIds", deployableNodes.map(nodeRef))}>Select all</Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => set("targetNodeIds", [])}>Clear</Button>
                    </div>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                  {deployableNodes.map((node) => <label key={node.id} className="flex min-w-0 items-center gap-3 rounded-lg border bg-background/50 p-3">
                    <Checkbox checked={globalProfileTargets(c, node.id, node.uuid)} onCheckedChange={(checked) =>
                      set("targetNodeIds", checked ? [...(c.targetNodeIds ?? []), nodeRef(node)] :
                        (c.targetNodeIds ?? []).filter((id) => id !== node.id && id !== node.uuid))} />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{node.tag || node.id}</span>
                      <span className="block truncate text-xs text-muted-foreground">{node.vpnDomain || node.id}</span>
                    </span>
                  </label>)}
                  </div>
                </>}
                {selectionError && <p className="text-xs text-destructive" role="alert">{selectionError}</p>}
              </> : <p className="text-sm text-muted-foreground">{row.tag || row.id}{row.vpnDomain ? ` · ${row.vpnDomain}` : ""}</p>}
            </section>
            {conflicts.length > 0 && <div className="space-y-3 rounded-lg border p-3 sm:col-span-2">
              <h4 className="text-sm font-semibold">Per-node port resolution</h4>
              {conflicts.map(({ node, message, issue }) => <div key={node.id} className="grid items-center gap-2 sm:grid-cols-[1fr_9rem_auto]">
                <div>
                  <p className="text-sm font-medium">{node.tag || node.id}</p>
                  <p className={issue ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{issue || message}</p>
                </div>
                <Input type="number" min={1} max={65535} aria-label={`Port for ${node.tag || node.id}`} placeholder="New port"
                  value={nodePortChoices[node.id] === "skip" ? "" : nodePortChoices[node.id] ?? ""}
                  onChange={(event) => setNodePortChoices((choices) => ({ ...choices, [node.id]: event.target.value }))} />
                <Button type="button" size="sm" variant="outline" aria-pressed={nodePortChoices[node.id] === "skip"}
                  onClick={() => setNodePortChoices((choices) => ({ ...choices, [node.id]: choices[node.id] === "skip" ? "" : "skip" }))}>
                  {nodePortChoices[node.id] === "skip" ? "Undo skip" : "Skip node"}
                </Button>
              </div>)}
            </div>}

          {assignmentAccounts && <section className="space-y-2 rounded-xl border border-border/70 bg-card/60 p-4">
            <Label>Assign to an existing account</Label>
            <Select value={selectedAccount?.id ?? "none"} onValueChange={setAssignmentId}>
              <SelectTrigger aria-label="Assign to an existing account"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Leave unassigned</SelectItem>
                {eligibleAccounts.map((account) => <SelectItem key={account.id} value={account.id}>{account.username}</SelectItem>)}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">Eligible accounts use this protocol and are assigned to this node.</p>
          </section>}
          {linked.length > 0 && <label className="flex items-start gap-3 rounded-xl border p-4">
            <Checkbox checked={syncLinked} onCheckedChange={(value) => setSyncLinked(value === true)} className="mt-0.5" />
            <span>
              <span className="block text-sm font-semibold">Sync shared edits to linked profiles</span>
              <span className="text-xs text-muted-foreground">Send changed settings and shared dial addresses to {linked.length} linked {linked.length === 1 ? "node" : "nodes"}. Each node keeps its TLS identity, listener port, and path.</span>
            </span>
          </label>}
          {others.length > 0 && (
            <section className="space-y-3 rounded-xl border border-border/70 bg-muted/10 p-4">
              <div className="flex items-center justify-between">
                <Label>Copy to additional nodes</Label>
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
              <p className="text-xs text-muted-foreground">Copies are created on new targets. Use a global profile for shared updates and node overrides. Profiles with managed keys use the global assignment flow.</p>
            </section>
          )}
          </div>}
          {step === 4 && <section className="space-y-4 rounded-xl border border-border/70 bg-card/60 p-4">
            <h3 className="font-semibold">{c.name.trim() || "Unnamed profile"}</h3>
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div><dt className="text-muted-foreground">Connection</dt><dd className="flex flex-wrap items-center gap-1.5"><ProtocolBadge protocol={c.protocol} size="xs" /> · {TRANSPORT_LABEL[c.transport]} · {SECURITY_LABEL[c.security]}</dd></div>
              <div><dt className="text-muted-foreground">Port</dt><dd className="font-mono">{c.port || "—"}</dd></div>
              <div><dt className="text-muted-foreground">Nodes</dt><dd>{activeNodes.map((node) => node.tag || node.id).join(", ") || "No active nodes"}</dd></div>
              <div><dt className="text-muted-foreground">Client protection</dt><dd>{c.protocol === "vless" && encOn ? "VLESS post-quantum encryption" : c.protocol === "vmess" ? `VMess cipher · ${c.vmessCipher || "auto"}` : SECURITY_LABEL[c.security]}</dd></div>
            </dl>
            {global && c.security === "tls" && !c.host && !c.sni && <p className="text-sm text-muted-foreground">Each node uses its own TLS domain and certificate.</p>}
            {!c.enabled && <p className="text-sm text-muted-foreground">This profile will be saved as disabled.</p>}
          </section>}
        {step === 4 && routeCheck?.version === routeVersion && <div className="max-h-36 space-y-2 overflow-y-auto border-t px-6 py-3 text-xs" aria-live="polite">
          {!routeCheck.rows.length && <p>No active node will receive this profile yet.</p>}
          {routeCheck.rows.map((result) => <div key={result.nodeId}>
            <p className="font-medium">{result.nodeId} · port {result.port} · {result.errors.length ? "Needs attention" : "Validation passed"}</p>
            {result.errors.map((error, index) => <p key={index} className="text-destructive">{error}</p>)}
            {result.routes.map((route, index) => <p key={index} className="text-muted-foreground">{route.match} → {route.target}</p>)}
            {global && result.errors.length > 0 && <div className="flex flex-wrap gap-1">
              {result.errors.some((error) => /port \d+ is in use/i.test(error)) &&
                <Button type="button" variant="link" size="sm" onClick={() => goToStep(3)}>Change node port</Button>}
              <Button type="button" variant="link" size="sm" onClick={() =>
                setNodePortChoices((choices) => ({ ...choices, [result.nodeId]: "skip" }))}>Skip {result.nodeId}</Button>
            </div>}
          </div>)}
        </div>}
        </div>
        <DialogFooter className="shrink-0 flex-row flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-popover px-3 py-3 sm:px-6">
          <Button type="button" variant="outline" disabled={busy} onClick={() => step === 0 ? onClose() : goToStep(step - 1)}>
            {step === 0 ? "Cancel" : "Back"}
          </Button>
          <div className="flex flex-wrap gap-2">
            {step === 4 ? <>
              <Button type="button" variant="outline" onClick={() => void checkRoutes()} disabled={busy || !!selectionError || Object.keys(errors).length > 0}>
                {checkingRoutes ? "Checking…" : "Check routes"}
              </Button>
              <Button type="button" onClick={() => void save()} disabled={busy}>
                {saving ? "Saving…" : checkingRoutes ? "Validating…" : "Save profile"}
              </Button>
            </> : <Button type="button" disabled={busy} onClick={() => goToStep(step + 1)}>Continue</Button>}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
