import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { startStaggeredPoll } from "@/lib/use-staggered-poll";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useBeatsQuery } from "@/lib/panel-queries";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { SectionCard } from "@/components/patterns/section-card";
import {
  ChevronDown, Download, Package, Play, ScrollText, Terminal, Radio, Cpu, Globe, Trash2,
  Settings2, RefreshCw, Eye, EyeOff, Shield, ShieldHalf, Send, MoreHorizontal, Loader2,
  CheckCircle2, XCircle, RotateCw, Wrench,
} from "lucide-react";
import { toast } from "sonner";
import {
  getAll, setInstalled, setOn, clearLogs, appendLog, type SvcId, type SvcState,
} from "@/lib/node-services-store";
import { api } from "@/lib/api";
import {
  listNodes, fetchNodeLogs, liveStatus, isNodeUp, patchNode, restartNodeService,
  manageNodeService, getNodeServiceJob, serviceActionAllowed,
  type ManagedService, type ServiceAction, type ServiceJob, type NodeProtocol,
} from "@/lib/nodes-store";
import {
  protocolState, protocolPresent, PROTOCOL_STATE_LABEL,
  type LiveServiceReport, type ProtocolState,
} from "@/lib/node-service-state";
import { getZivpnObfs, rotateZivpnObfs } from "@/lib/zivpn-obfs-store";
import {
  getZivpnNodeConfig, setZivpnNodeConfig, resolveZivpnConfig,
} from "@/lib/zivpn-node-config-store";

type RowId = ManagedService | "nginx";

const META: Record<RowId, { label: string; sub: string; icon: typeof Cpu; accent: string; unit: string }> = {
  ssh: { label: "SSH", sub: "Tunnel accounts + SSH-WebSocket bridge", icon: Terminal, accent: "text-primary", unit: "ssh" },
  xray: { label: "Xray", sub: "VLESS / VMess / Trojan / REALITY", icon: Cpu, accent: "text-primary", unit: "xray" },
  zivpn: { label: "ZIVPN UDP", sub: "UDP high-throughput tunnel", icon: Radio, accent: "text-success", unit: "zivpn" },
  wireguard: { label: "WireGuard", sub: "WireGuard app · UDP", icon: Shield, accent: "text-primary", unit: "wg-quick@grvpn-wg" },
  amneziawg: { label: "AmneziaWG", sub: "WireGuard that is harder to block · UDP", icon: ShieldHalf, accent: "text-primary", unit: "awg-quick@grvpn-awg" },
  mtproto: { label: "Telegram proxy", sub: "MTProto proxy for the Telegram app", icon: Send, accent: "text-primary", unit: "autoscript-mtproto" },
  nginx: { label: "NGINX", sub: "TLS front + reverse proxy for Xray", icon: Globe, accent: "text-warning", unit: "nginx" },
};
const ORDER: RowId[] = ["ssh", "xray", "zivpn", "wireguard", "amneziawg", "mtproto", "nginx"];

const ACTION_LABEL: Record<ServiceAction, string> = {
  install: "Installing", reinstall: "Reinstalling", uninstall: "Uninstalling",
  enable: "Turning on", disable: "Turning off", restart: "Restarting",
};
const ACTION_DONE: Record<ServiceAction, string> = {
  install: "installed", reinstall: "reinstalled", uninstall: "uninstalled",
  enable: "turned on", disable: "turned off", restart: "restarted",
};

/** Live systemd state pushed by the node agent (heartbeat -> node feed). */
export type LiveSvc = LiveServiceReport;

function useLiveServices(nodeId: string) {
  // Shared ["panel","beats"] query: one request for every card on the page.
  const { data: beats } = useBeatsQuery<any>(5_000);
  const live = useMemo(() => {
    const b = (beats as any)?.[nodeId];
    if (b?.services && typeof b.services === "object") {
      return { svc: b.services as Record<string, LiveSvc>, at: Number(b.lastSeenAt ?? 0) };
    }
    return null;
  }, [beats, nodeId]);
  // A beat older than 90 s means the node went quiet — don't claim it's running.
  const stale = !live || (live.at > 0 && Date.now() - live.at > 90_000);
  return { live: stale ? null : live?.svc ?? null, stale: !!live && stale };
}

function fmtUptime(sec: number): string {
  if (!sec || sec < 0) return "";
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m`;
  return `${sec}s`;
}

const LOCAL_SVC: Partial<Record<RowId, SvcId>> = { ssh: "ssh", xray: "xray", zivpn: "zivpn", nginx: "nginx" };

export function NodeServicesCard({ nodeId }: { nodeId: string }) {
  const [state, setState] = useState<Record<SvcId, SvcState>>(() => getAll(nodeId));
  const { live, stale } = useLiveServices(nodeId);
  const qc = useQueryClient();
  const row = listNodes().find((n) => n.id === nodeId);
  const reachable = row ? isNodeUp(liveStatus(row)) : false;
  const isMaster = !!row?.isMaster;
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: () => api.settings.get() });
  const vpnRoot = (settings?.vpnUsePanelDomain === false ? settings?.vpnDomain : settings?.domain) || settings?.domain || "";

  const [job, setJob] = useState<ServiceJob | null>(null);
  const [showJobLog, setShowJobLog] = useState(false);
  const [confirm, setConfirm] = useState<{ svc: ManagedService; action: ServiceAction } | null>(null);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const announced = useRef<string>("");
  const running = job?.state === "running";

  useEffect(() => {
    const t = setInterval(() => setState(getAll(nodeId)), 10_000);
    return () => clearInterval(t);
  }, [nodeId]);

  // Reflect a finished change in the panel's own records.
  const recordResult = useCallback((j: ServiceJob) => {
    if (!j.service || !j.action || j.state !== "ok") return;
    const local = LOCAL_SVC[j.service];
    if (local) {
      if (j.action === "install" || j.action === "reinstall") { setInstalled(nodeId, local, true); setOn(nodeId, local, true); }
      if (j.action === "uninstall") setInstalled(nodeId, local, false);
      if (j.action === "enable") setOn(nodeId, local, true);
      if (j.action === "disable") setOn(nodeId, local, false);
      setState(getAll(nodeId));
    }
    // Keep the server's delivery list in step for the core planes.
    const r = listNodes().find((n) => n.id === nodeId);
    if (r && (j.service === "xray" || j.service === "zivpn")) {
      const p = j.service as NodeProtocol;
      const has = r.protocols.includes(p);
      if ((j.action === "install" || j.action === "reinstall") && !has) patchNode(nodeId, { protocols: [...r.protocols, p] });
      if (j.action === "uninstall" && has && r.protocols.length > 1) patchNode(nodeId, { protocols: r.protocols.filter((x) => x !== p) });
    }
    void qc.invalidateQueries({ queryKey: ["panel", "beats"] });
  }, [nodeId, qc]);

  const poll = useCallback(async (attempt = 0) => {
    if (!row || isMaster) return;
    const r = await getNodeServiceJob(row);
    if (r.ok) {
      setJob(r.job);
      const key = `${r.job.service}:${r.job.action}:${r.job.startedAt}`;
      if (r.job.state !== "running" && r.job.state !== "idle" && announced.current && announced.current === key) {
        announced.current = "";
        const label = META[(r.job.service ?? "ssh") as RowId]?.label ?? r.job.service;
        if (r.job.state === "ok") toast.success(`${label} ${ACTION_DONE[r.job.action as ServiceAction] ?? "done"}`);
        else toast.error(`${label}: ${r.job.error || "failed"}`);
        recordResult(r.job);
      }
      if (r.job.state !== "running") return;
    }
    // Keep polling while the job runs; the agent restarts at the end of an
    // install, so a few failed polls in a row are expected.
    if (attempt > 600) return;
    pollRef.current = setTimeout(() => void poll(attempt + 1), 3_000);
  }, [row, isMaster, recordResult]);

  // Pick up a change that is already running (another tab, page reload).
  useEffect(() => {
    if (!reachable || isMaster) return;
    void poll();
    return () => { if (pollRef.current) clearTimeout(pollRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeId, reachable, isMaster]);

  const run = async (svc: ManagedService, action: ServiceAction) => {
    if (!row) return;
    if (svc === "zivpn" && (action === "install" || action === "reinstall")) {
      const cur = getZivpnNodeConfig(nodeId);
      getZivpnObfs();
      setZivpnNodeConfig(nodeId, { host: cur.host || vpnRoot, sni: cur.sni || vpnRoot, obfsSource: cur.obfsSource || "panel" });
    }
    const res = await manageNodeService(row, svc, action);
    if (!res.ok) { toast.error(`${META[svc].label}: ${res.detail}`); return; }
    const started: ServiceJob = { service: svc, action, state: "running", startedAt: Math.floor(Date.now() / 1000), log: "" };
    setJob(started);
    setShowJobLog(action === "install" || action === "reinstall");
    toast.info(`${ACTION_LABEL[action]} ${META[svc].label}…`);
    // Status polling reads the node's own start time; match on service+action.
    announced.current = "";
    if (pollRef.current) clearTimeout(pollRef.current);
    const first = await getNodeServiceJob(row);
    if (first.ok && first.job.service === svc && first.job.action === action) {
      announced.current = `${first.job.service}:${first.job.action}:${first.job.startedAt}`;
      setJob(first.job);
      if (first.job.state !== "running") {
        // Very quick jobs (on/off) can finish before the first poll.
        announced.current = "";
        if (first.job.state === "ok") { toast.success(`${META[svc].label} ${ACTION_DONE[action]}`); recordResult(first.job); }
        else toast.error(`${META[svc].label}: ${first.job.error || "failed"}`);
        return;
      }
    }
    pollRef.current = setTimeout(() => void poll(1), 3_000);
  };

  const ask = (svc: ManagedService, action: ServiceAction) => {
    if (action === "uninstall" || action === "reinstall" || action === "disable") setConfirm({ svc, action });
    else void run(svc, action);
  };

  const jobLabel = job?.service ? META[job.service as RowId]?.label ?? job.service : "";
  const showJob = job && job.state !== "idle" && job.service && job.action;

  return (
    <SectionCard
      icon={Package}
      title="Protocols & services"
      meta={
        <Badge
          variant="outline"
          className={`text-[10px] font-medium ${
            live ? "border-success/40 bg-success/10 text-success"
                 : stale ? "border-warning/40 bg-warning/10 text-warning"
                 : "text-muted-foreground"
          }`}
        >
          <span className={`mr-1.5 inline-flex h-1.5 w-1.5 rounded-full ${live ? "animate-pulse bg-success" : stale ? "bg-warning" : "bg-muted-foreground/60"}`} />
          {live ? "live · agent" : stale ? "agent quiet" : "no agent data"}
        </Badge>
      }
    >
      {isMaster ? (
        <p className="text-xs text-muted-foreground">
          This is the panel's own server. Its protocols are set up by the panel installer, so they are shown here but changed from the server itself.
        </p>
      ) : !reachable ? (
        <p className="text-xs text-muted-foreground">This server is offline. Protocols can be changed once it reports in again.</p>
      ) : null}

      {showJob ? (
        <div className={`rounded-lg border p-3 ${job!.state === "failed" ? "border-destructive/40 bg-destructive/5" : job!.state === "ok" ? "border-success/40 bg-success/5" : "border-primary/40 bg-primary/5"}`}>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {job!.state === "running" ? <Loader2 className="h-4 w-4 animate-spin text-primary" />
              : job!.state === "ok" ? <CheckCircle2 className="h-4 w-4 text-success" />
              : <XCircle className="h-4 w-4 text-destructive" />}
            <span className="font-medium">
              {job!.state === "running"
                ? `${ACTION_LABEL[job!.action!]} ${jobLabel}…`
                : `${jobLabel} ${job!.state === "ok" ? ACTION_DONE[job!.action!] : `— ${ACTION_LABEL[job!.action!].toLowerCase()} failed`}`}
            </span>
            {job!.state === "failed" && job!.error ? <span className="text-xs text-destructive">{job!.error}</span> : null}
            <Button size="sm" variant="ghost" className="ml-auto h-7" onClick={() => setShowJobLog((v) => !v)}>
              <ScrollText className="mr-1.5 h-3.5 w-3.5" />{showJobLog ? "Hide details" : "Details"}
            </Button>
          </div>
          {showJobLog ? (
            <pre className="mono mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border/50 bg-background/70 p-2 text-[11px] leading-relaxed text-foreground/85">
              {job!.log?.trim() || "Waiting for the server…"}
            </pre>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-3">
        {ORDER.map((svc) => (
          <SvcRow
            key={svc}
            svc={svc}
            localState={LOCAL_SVC[svc] ? state[LOCAL_SVC[svc]!] : undefined}
            live={live?.[svc] ?? null}
            nodeRow={row ?? null}
            canManage={!isMaster && reachable}
            busy={running}
            activeJob={running && job?.service === svc ? job!.action! : null}
            onAction={(a) => ask(svc as ManagedService, a)}
            onRestartNginx={async () => {
              if (!row) return;
              const r = await restartNodeService(row, "nginx");
              if (r.ok) toast.success("NGINX restarted"); else toast.error(`NGINX: ${r.detail}`);
            }}
            onClear={LOCAL_SVC[svc] ? () => { clearLogs(nodeId, LOCAL_SVC[svc]!); setState(getAll(nodeId)); } : undefined}
            extra={svc === "zivpn" && protocolPresent(protocolState(live?.zivpn ?? null))
              ? <ZivpnConfigPanel nodeId={nodeId} vpnRoot={vpnRoot} />
              : null}
          />
        ))}
      </div>

      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm ? `${confirm.action === "uninstall" ? "Uninstall" : confirm.action === "reinstall" ? "Reinstall" : "Turn off"} ${META[confirm.svc].label}?` : ""}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.action === "uninstall"
                ? "Customers on this protocol lose their connection to this server. Their accounts stay in the panel, and server keys are kept so their configs work again after a later install."
                : confirm?.action === "reinstall"
                  ? "The protocol is downloaded and set up again. Customers are briefly disconnected; settings and keys are kept."
                  : "Customers on this protocol lose their connection to this server until you turn it back on. It stays off after updates and restarts."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={confirm?.action === "reinstall" ? "" : "bg-destructive text-destructive-foreground hover:bg-destructive/90"}
              onClick={() => { if (confirm) void run(confirm.svc, confirm.action); setConfirm(null); }}
            >
              {confirm?.action === "uninstall" ? "Uninstall" : confirm?.action === "reinstall" ? "Reinstall" : "Turn off"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SectionCard>
  );
}

const STATE_BADGE: Record<ProtocolState, string> = {
  running: "border-success/40 bg-success/10 text-success",
  stopped: "border-warning/40 bg-warning/10 text-warning",
  off: "border-border/60 bg-muted/40 text-muted-foreground",
  missing: "border-border/60 bg-muted/30 text-muted-foreground",
  unknown: "border-border/60 bg-muted/30 text-muted-foreground",
};

function SvcRow({
  svc, localState, live, nodeRow, canManage, busy, activeJob, onAction, onRestartNginx, onClear, extra,
}: {
  svc: RowId;
  localState?: SvcState;
  live: LiveSvc | null;
  nodeRow: ReturnType<typeof listNodes>[number] | null;
  canManage: boolean;
  busy: boolean;
  activeJob: ServiceAction | null;
  onAction: (a: ServiceAction) => void;
  onRestartNginx: () => void;
  onClear?: () => void;
  extra?: React.ReactNode;
}) {
  const meta = META[svc];
  const Icon = meta.icon;
  const [open, setOpen] = useState(false);
  const st = protocolState(live);
  const present = protocolPresent(st);
  const managed = svc !== "nginx";
  const allowed = (a: ServiceAction) => managed && serviceActionAllowed(svc as ManagedService, a);
  const disabled = !canManage || busy;
  const [agentLog, setAgentLog] = useState<string[] | null>(null);
  const [logBusy, setLogBusy] = useState(false);

  const pullLogs = async () => {
    if (!nodeRow || !live) return;
    setLogBusy(true);
    const unit = live.unit || meta.unit;
    const r = await fetchNodeLogs(nodeRow, { units: [unit], lines: 80 });
    setLogBusy(false);
    if (!r.ok) { setAgentLog(null); return; }
    const text = r.logs[unit] ?? "";
    setAgentLog(text ? text.split("\n").filter(Boolean) : []);
  };

  useEffect(() => {
    if (!open || !live || !nodeRow) return;
    return startStaggeredPoll(pullLogs, 10_000, { immediate: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, live?.unit, nodeRow?.id]);

  const logLines = agentLog ?? localState?.logs ?? [];

  const download = () => {
    const blob = new Blob([logLines.join("\n") + "\n"], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `${svc}.log`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 500);
  };

  return (
    <div className="rounded-xl border border-border/60 bg-background/40">
      <div className="flex flex-wrap items-center gap-3 p-3">
        <div className={`flex h-9 w-9 items-center justify-center rounded-lg bg-muted/40 ring-1 ring-border/60 ${meta.accent}`}>
          <Icon className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1 basis-[calc(100%-3rem)] sm:basis-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{meta.label}</span>
            <Badge variant="outline" className={`text-xs ${STATE_BADGE[st]}`}>
              <span className={`mr-1 inline-flex h-1.5 w-1.5 rounded-full ${st === "running" ? "bg-success" : st === "stopped" ? "bg-warning" : "bg-muted-foreground/60"}`} />
              {activeJob ? `${ACTION_LABEL[activeJob].toLowerCase()}…` : PROTOCOL_STATE_LABEL[st]}
            </Badge>
            {live && st === "running" && (live.uptime ?? 0) > 0 ? (
              <span className="mono text-xs text-muted-foreground">up {fmtUptime(live.uptime ?? 0)}</span>
            ) : null}
          </div>
          <div className="mono mt-0.5 truncate text-xs text-muted-foreground">{meta.sub}</div>
        </div>

        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          {managed && !present && st !== "unknown" ? (
            <Button size="sm" onClick={() => onAction("install")} disabled={disabled}>
              {activeJob === "install" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Play className="mr-1.5 h-3.5 w-3.5" />}
              Install
            </Button>
          ) : null}
          {managed && present && allowed("disable") ? (
            <div className="flex items-center gap-1.5 rounded-md border border-border/60 bg-background/60 px-2 py-1">
              <span className="text-[10px] font-medium text-muted-foreground">{st === "off" ? "off" : "on"}</span>
              <Switch
                checked={st !== "off"}
                disabled={disabled}
                onCheckedChange={(v) => onAction(v ? "enable" : "disable")}
                aria-label={`Turn ${meta.label} ${st === "off" ? "on" : "off"}`}
              />
            </div>
          ) : null}
          {present && st !== "off" ? (
            <Button
              size="sm" variant="outline" disabled={disabled}
              onClick={() => (svc === "nginx" ? onRestartNginx() : onAction("restart"))}
            >
              <RotateCw className="mr-1.5 h-3.5 w-3.5" />Restart
            </Button>
          ) : null}
          {managed && present ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="ghost" disabled={disabled} aria-label={`More actions for ${meta.label}`}>
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => onAction("reinstall")}>
                  <Wrench className="mr-2 h-3.5 w-3.5" />Reinstall
                </DropdownMenuItem>
                {allowed("uninstall") ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => onAction("uninstall")}>
                      <Trash2 className="mr-2 h-3.5 w-3.5" />Uninstall
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            <ScrollText className="mr-1.5 h-3.5 w-3.5" />
            Logs
            <ChevronDown className={`ml-1 h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
          </Button>
        </div>
      </div>

      <div className={`grid transition-[grid-template-rows] duration-300 ease-out ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
        <div className="overflow-hidden">
          <div className="border-t border-border/50 p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="mono text-[10px] text-muted-foreground">
                {logLines.length} line{logLines.length === 1 ? "" : "s"} · {agentLog ? "journalctl (live)" : "panel buffer"}
                {logBusy ? " · refreshing" : ""}
              </span>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="ghost" onClick={download} disabled={logLines.length === 0}>
                  <Download className="mr-1.5 h-3.5 w-3.5" />Download
                </Button>
                {onClear ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="border-destructive/40 text-destructive hover:bg-destructive/10"
                    disabled={logLines.length === 0}
                    onClick={() => { onClear(); toast.success("Logs cleared"); }}
                  >
                    <Trash2 className="mr-1.5 h-3.5 w-3.5" />Clear
                  </Button>
                ) : null}
              </div>
            </div>
            <div className="mono max-h-72 overflow-auto rounded-lg border border-border/50 bg-background/70 p-3 text-xs leading-relaxed">
              {logLines.length === 0 ? (
                <div className="text-muted-foreground italic">No log lines.</div>
              ) : (
                logLines.slice().reverse().map((l, i) => (
                  <div key={i} className="whitespace-pre-wrap break-all text-foreground/85">{l}</div>
                ))
              )}
            </div>
            {extra ? <div className="mt-3">{extra}</div> : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function ZivpnConfigPanel({ nodeId, vpnRoot }: { nodeId: string; vpnRoot: string }) {
  const [cfg, setCfg] = useState(() => getZivpnNodeConfig(nodeId));
  const [panelObfs, setPanelObfs] = useState<string>(() => getZivpnObfs());
  const [showObfs, setShowObfs] = useState(false);
  const [dirty, setDirty] = useState(false);
  const effective = resolveZivpnConfig(nodeId, vpnRoot);

  const save = () => {
    const next = setZivpnNodeConfig(nodeId, {
      host: cfg.host?.trim() || undefined,
      sni: cfg.sni?.trim() || undefined,
      obfsSource: cfg.obfsSource,
      customObfs: cfg.obfsSource === "custom" ? (cfg.customObfs || "") : undefined,
    });
    setCfg(next);
    setDirty(false);
    appendLog(nodeId, "zivpn", `config updated: host=${next.host || vpnRoot || "unset"} sni=${next.sni || next.host || vpnRoot || "unset"} obfs=${next.obfsSource}`);
    toast.success("ZIVPN config saved & pushed to node");
  };

  const rotatePanel = () => {
    const v = rotateZivpnObfs();
    setPanelObfs(v);
    toast.success("Panel OBFS rotated — synced to every node using panel source");
  };

  return (
    <div className="rounded-lg border border-success/20 bg-success/[0.03] p-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-success">
          <Settings2 className="h-3.5 w-3.5" /> ZIVPN config
        </div>
        <span className="mono text-xs text-muted-foreground">
          effective host <span className="text-foreground/80">{effective.host || "—"}</span> · sni <span className="text-foreground/80">{effective.sni || "—"}</span>
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label className="text-xs">Host (address)</Label>
          <Input className="mono h-8 text-xs" placeholder={vpnRoot || "vpn.example.com"}
            value={cfg.host ?? ""}
            onChange={(e) => { setCfg({ ...cfg, host: e.target.value }); setDirty(true); }} />
          <p className="text-xs text-muted-foreground">Blank = VPN root domain <span className="mono">{vpnRoot || "unset"}</span></p>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">SNI (TLS)</Label>
          <Input className="mono h-8 text-xs" placeholder={cfg.host || vpnRoot || "sni.example.com"}
            value={cfg.sni ?? ""}
            onChange={(e) => { setCfg({ ...cfg, sni: e.target.value }); setDirty(true); }} />
          <p className="text-xs text-muted-foreground">Blank = host, then VPN root</p>
        </div>
      </div>

      <div className="space-y-2">
        <Label className="text-xs">OBFS password source</Label>
        <div className="flex gap-2">
          <Button size="sm" variant={cfg.obfsSource === "panel" ? "default" : "outline"}
            onClick={() => { setCfg({ ...cfg, obfsSource: "panel" }); setDirty(true); }}>
            Panel (synced)
          </Button>
          <Button size="sm" variant={cfg.obfsSource === "custom" ? "default" : "outline"}
            onClick={() => { setCfg({ ...cfg, obfsSource: "custom", customObfs: cfg.customObfs || panelObfs }); setDirty(true); }}>
            Custom (this node only)
          </Button>
        </div>
        {cfg.obfsSource === "panel" ? (
          <div className="flex items-center gap-2 rounded-md border border-border/50 bg-background/60 p-2">
            <span className="text-[10px] font-medium text-muted-foreground">panel</span>
            <Input readOnly className="mono h-7 text-xs" type={showObfs ? "text" : "password"} value={panelObfs} />
            <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setShowObfs((s) => !s)}>
              {showObfs ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </Button>
            <Button size="sm" variant="outline" onClick={rotatePanel} title="Rotate & sync to every node using panel source">
              <RefreshCw className="mr-1 h-3.5 w-3.5" />Rotate
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <Input className="mono h-8 text-xs" type={showObfs ? "text" : "password"}
              placeholder="Per-node OBFS password"
              value={cfg.customObfs ?? ""}
              onChange={(e) => { setCfg({ ...cfg, customObfs: e.target.value }); setDirty(true); }} />
            <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => setShowObfs((s) => !s)}>
              {showObfs ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </Button>
          </div>
        )}
      </div>

      <div className="flex justify-end">
        <Button size="sm" onClick={save} disabled={!dirty}>Save & push</Button>
      </div>
    </div>
  );
}

