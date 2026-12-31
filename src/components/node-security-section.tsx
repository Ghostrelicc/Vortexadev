import { CountryFlag } from "@/components/ui/country-flag";
import { useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge, StatusChip } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ShieldCheck,
  Lock,
  ScrollText,
  Trash2,
  Download,
  Network,
  Save,
  Server,
  ShieldAlert,
  Fingerprint,
  KeyRound,
  Radio,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { listNodes, upsertNode } from "@/lib/nodes-store";
import { listAudit, clearAudit, type NodeAuditAction } from "@/lib/node-audit-store";
import { CardHeaderRow } from "@/components/patterns/card-header";
import { SectionCard } from "@/components/patterns/section-card";
import { EmptyState } from "@/components/patterns/empty-state";
import { GRID_4 } from "@/components/patterns/page";
import { cn } from "@/lib/utils";
import { MultiLoginEnforcementCard } from "@/components/multi-login-enforcement-card";
import type { BadgeProps } from "@/components/ui/badge";


function fmt(ts: number) {
  return new Date(ts).toLocaleString();
}
function relDays(ts: number) {
  const d = Math.round((ts - Date.now()) / (24 * 60 * 60_000));
  if (d === 0) return "today";
  if (d > 0) return `in ${d}d`;
  return `${-d}d ago`;
}

const ACTION_LABEL: Record<NodeAuditAction, string> = {
  "node.add": "Node added",
  "node.update": "Node updated",
  "node.delete": "Node deleted",
  "node.bulk": "Bulk patch",
  "node.enable": "Node enabled",
  "node.disable": "Node disabled",
  "token.rotate": "Token rotated",
  "token.revoke": "Token revoked",
  "cert.issue": "Cert issued",
  "cert.rotate": "Cert rotated",
  "cert.revoke": "Cert revoked",
  "config.push": "Config push",
  "agent.restart": "Agent restart",
  "ca.rotate": "CA rotated",
  "audit.prune": "Audit pruned",
  "benchmark.run": "Benchmark run",
  "node.install": "Node installed",
  "routing.change": "Routing changed",
};

/** Audit action → status tone (badge variant + rail accent). Colour is never the only signal. */
type Tone = { variant: NonNullable<BadgeProps["variant"]>; rail: string };
function auditTone(action: NodeAuditAction): Tone {
  switch (action) {
    case "node.delete":
    case "token.revoke":
    case "cert.revoke":
    case "audit.prune":
    case "ca.rotate":
      return { variant: "destructive", rail: "rail-critical" };
    case "node.disable":
    case "token.rotate":
    case "cert.rotate":
    case "config.push":
    case "agent.restart":
      return { variant: "warning", rail: "rail-warning" };
    case "node.add":
    case "node.install":
    case "node.enable":
    case "cert.issue":
      return { variant: "success", rail: "rail-success" };
    default:
      return { variant: "default", rail: "rail-primary" };
  }
}

export function NodeSecuritySection() {
  const [tick, setTick] = useState(0);
  const bump = () => setTick((x) => x + 1);
  const nodes = useMemo(() => listNodes(), [tick]);

  // Audit
  const [filterNode, setFilterNode] = useState<string>("all");
  const [filterAction, setFilterAction] = useState<string>("all");
  const allAudit = useMemo(() => listAudit(), [tick]);
  const audit = useMemo(() => {
    let rows = allAudit;
    if (filterNode !== "all") rows = rows.filter((r) => r.nodeId === filterNode);
    if (filterAction !== "all") rows = rows.filter((r) => r.action === filterAction);
    return rows;
  }, [allAudit, filterNode, filterAction]);

  // Fleet lockdown posture — derived from existing node allowlists.
  const openPorts = nodes.filter((n) => (n.allowedPanelIps ?? []).length === 0).length;
  const locked = nodes.length - openPorts;

  function doPrune(days: number) {
    clearAudit({ olderThanDays: days });
    toast.success(`Pruned entries older than ${days}d`, { important: true });
    bump();
  }
  function doClearAll() {
    if (!window.confirm("Clear the entire audit log? This cannot be undone.")) return;
    clearAudit();
    toast.success("Audit log cleared", { important: true });
    bump();
  }
  function doExport() {
    const rows = listAudit();
    const header = ["at", "nodeId", "action", "actor", "ip", "detail"];
    const csv = [header.join(",")]
      .concat(
        rows.map((r) =>
          [
            new Date(r.at).toISOString(),
            r.nodeId,
            r.action,
            r.actor,
            r.ip,
            `"${(r.detail || "").replace(/"/g, '""')}"`,
          ].join(","),
        ),
      )
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `node-audit-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="space-y-4" aria-label="Node security">
      <MultiLoginEnforcementCard />

      <div className={GRID_4}>
        <StatMetric icon={Server} label="Registered nodes" value={nodes.length} />
        <StatMetric
          icon={Lock}
          label="Panel-only locked"
          value={locked}
          rail="rail-success"
          hint={
            nodes.length ? `${Math.round((locked / nodes.length) * 100)}% of fleet` : "no nodes"
          }
          tone="success"
        />
        <StatMetric
          icon={ShieldAlert}
          label="Control port open"
          value={openPorts}
          rail={openPorts ? "rail-critical" : "rail-offline"}
          hint={openPorts ? "needs allowlist" : "all locked down"}
          tone={openPorts ? "destructive" : "muted"}
        />
        <StatMetric
          icon={ScrollText}
          label="Audit entries"
          value={allAudit.length}
          rail="rail-primary"
          mono
        />
      </div>

      <Tabs defaultValue="transport">
        <TabsList>
          <TabsTrigger value="transport">
            <Lock className="size-4 mr-2" />
            Transport security
          </TabsTrigger>
          <TabsTrigger value="firewall">
            <Network className="size-4 mr-2" />
            Control-plane firewall
          </TabsTrigger>
          <TabsTrigger value="audit">
            <ScrollText className="size-4 mr-2" />
            Audit log
          </TabsTrigger>
        </TabsList>

        <TabsContent value="transport" className="pt-4 space-y-3">
          <SectionCard
            icon={ShieldCheck}
            title="How the panel talks to a node"
            subtitle={
              <span className="text-micro font-medium text-muted-foreground/80">
                4 active controls
              </span>
            }
            bodyClassName="space-y-2.5"
          >
            <ControlRow
              icon={Fingerprint}
              rail="rail-success"
              title="Agent TLS — pinned"
              body={
                <>
                  install.sh generates a certificate on the node itself and the panel pins its
                  SHA-256 fingerprint, so a man-in-the-middle with a valid public cert is still
                  rejected.
                </>
              }
            />
            <ControlRow
              icon={ShieldCheck}
              rail="rail-success"
              title="Public TLS for the VPN planes"
              body={
                <>
                  acme.sh issues a Let&apos;s Encrypt certificate for the node&apos;s VPN and panel
                  domains; Xray, ZIVPN and nginx all read it from{" "}
                  <code className="mono rounded bg-muted/60 px-1 py-0.5 text-caption">
                    /etc/autoscript/tls
                  </code>
                  .
                </>
              }
            />
            <ControlRow
              icon={KeyRound}
              rail="rail-primary"
              title="Signed shared secret"
              body={
                <>
                  The installer receives{" "}
                  <code className="mono rounded bg-muted/60 px-1 py-0.5 text-caption">
                    NODE_SHARED_SECRET
                  </code>{" "}
                  server-side (never in the copied one-liner) and every RPC is signed with it.
                </>
              }
            />
            <ControlRow
              icon={Network}
              rail="rail-primary"
              title="Network lockdown"
              body={
                <>
                  The agent control port only accepts the panel&apos;s IPs — see the Control-plane
                  firewall tab.
                </>
              }
            />
          </SectionCard>
        </TabsContent>

        <TabsContent value="firewall" className="pt-4 space-y-3">
          <div className="flex items-start gap-3 rounded-xl border border-border/60 surface p-4 text-xs leading-relaxed text-muted-foreground">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary">
              <ShieldAlert className="h-4 w-4" />
            </span>
            <p>
              Restrict each node's control port (agent RPC) so only the panel's public IP can reach
              it. Everyone else gets a TCP DROP — the API surface is invisible to the internet.
              Rules are baked into the installer and re-applied on every enrol.
            </p>
          </div>
          {nodes.length === 0 ? (
            <Card>
              <EmptyState
                inset
                icon={Server}
                title="No nodes registered"
                description="Install a node to configure its control-plane firewall."
              />
            </Card>
          ) : (
            nodes.map((n) => <FirewallCard key={n.id} nodeId={n.id} onSaved={bump} />)
          )}
        </TabsContent>

        <TabsContent value="audit" className="pt-4 space-y-3">
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-end gap-3 p-4">
              <div className="space-y-1">
                <Label className="stat-label">Node</Label>
                <Select value={filterNode} onValueChange={setFilterNode}>
                  <SelectTrigger className="w-[220px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All nodes</SelectItem>
                    <SelectItem value="*">Global (*)</SelectItem>
                    {nodes.map((n) => (
                      <SelectItem key={n.id} value={n.id}>
                        {n.id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="stat-label">Action</Label>
                <Select value={filterAction} onValueChange={setFilterAction}>
                  <SelectTrigger className="w-[220px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All actions</SelectItem>
                    {(Object.keys(ACTION_LABEL) as NodeAuditAction[]).map((a) => (
                      <SelectItem key={a} value={a}>
                        {ACTION_LABEL[a]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex-1" />
              <Button size="sm" variant="outline" onClick={doExport}>
                <Download className="size-3.5 mr-1.5" />
                Export CSV
              </Button>
              <Button size="sm" variant="outline" onClick={() => doPrune(30)}>
                Prune &gt; 30d
              </Button>
              <Button size="sm" variant="outline" onClick={() => doPrune(7)}>
                Prune &gt; 7d
              </Button>
              <Button size="sm" variant="destructive" onClick={doClearAll}>
                <Trash2 className="size-3.5 mr-1.5" />
                Clear all
              </Button>
            </div>
          </Card>

          <Card className="overflow-hidden">
            <CardHeaderRow
              icon={Radio}
              title="Audit trail"
              meta={
                <span className="text-micro font-medium text-muted-foreground">
                  {audit.length.toLocaleString()} shown
                </span>
              }
            />
            <div className="divide-y divide-border/60">
              {audit.length === 0 && (
                <EmptyState inset icon={ScrollText} title="No audit entries match this filter" />
              )}
              {audit.map((r) => {
                const tone = auditTone(r.action);
                return (
                  <div
                    key={r.id}
                    className={cn(
                      "rail flex items-start gap-3 px-4 py-3 text-sm transition-colors hover:bg-muted/20",
                      tone.rail,
                    )}
                  >
                    <div className="mono w-36 shrink-0 text-caption leading-relaxed text-muted-foreground">
                      {fmt(r.at)}
                      <div className="text-muted-foreground/60">{relDays(r.at)}</div>
                    </div>
                    <Badge variant={tone.variant} size="sm" className="mt-0.5 shrink-0">
                      {ACTION_LABEL[r.action] ?? r.action}
                    </Badge>
                    <div className="mono w-32 shrink-0 truncate text-caption text-foreground/80">
                      {r.nodeId}
                    </div>
                    <div className="min-w-0 flex-1 text-xs leading-relaxed text-foreground/90">
                      {r.detail}
                    </div>
                    <div className="mono shrink-0 text-caption text-muted-foreground">
                      {r.actor} · {r.ip}
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        </TabsContent>
      </Tabs>
    </section>
  );
}

/** Compact metric tile with a status rail — local to this page's summary strip. */
function StatMetric({
  icon: Icon,
  label,
  value,
  hint,
  rail = "rail-primary",
  tone = "muted",
  mono,
}: {
  icon: typeof Server;
  label: string;
  value: number | string;
  hint?: string;
  rail?: string;
  tone?: "success" | "destructive" | "warning" | "muted";
  mono?: boolean;
}) {
  return (
    <div className={cn("rail stat-tile flex flex-col gap-2.5 p-4", rail)}>
      <div className="flex items-center gap-2">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary">
          <Icon className="h-3.5 w-3.5" />
        </span>
        <span className="stat-label truncate">{label}</span>
      </div>
      <div className="mono font-display text-[1.4rem] font-bold leading-none tracking-tight text-foreground">
        {typeof value === "number" ? value.toLocaleString() : value}
      </div>
      {hint && (
        <div
          className={cn(
            "mono text-micro font-semibold leading-snug",
            tone === "success" && "text-success",
            tone === "destructive" && "text-destructive",
            tone === "warning" && "text-warning",
            tone === "muted" && "text-muted-foreground/80",
          )}
        >
          {hint}
        </div>
      )}
      {!hint && mono && (
        <div className="mono text-micro font-semibold text-muted-foreground/70">audit log</div>
      )}
    </div>
  );
}

/** A single security-control row inside the Transport tab. */
function ControlRow({
  icon: Icon,
  title,
  body,
  rail,
}: {
  icon: typeof Server;
  title: string;
  body: React.ReactNode;
  rail: string;
}) {
  return (
    <div
      className={cn(
        "rail flex items-start gap-3 rounded-lg border border-border/50 bg-muted/15 p-3",
        rail,
      )}
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary">
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0">
        <div className="font-display text-sm font-semibold tracking-tight text-foreground">
          {title}
        </div>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{body}</p>
      </div>
    </div>
  );
}

function FirewallCard({ nodeId, onSaved }: { nodeId: string; onSaved: () => void }) {
  const node = listNodes().find((n) => n.id === nodeId);
  const [text, setText] = useState((node?.allowedPanelIps ?? []).join(", "));
  const [port, setPort] = useState(node?.agentPort ?? 8443);
  if (!node) return null;
  const parsed = text
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const invalid = parsed.filter(
    (ip) => !/^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$|^[a-f0-9:]+(\/\d{1,3})?$/i.test(ip),
  );
  const open = parsed.length === 0;

  function save() {
    if (invalid.length > 0) {
      toast.error(`Invalid IP/CIDR: ${invalid.join(", ")}`);
      return;
    }
    if (port < 1 || port > 65535) {
      toast.error("Invalid port");
      return;
    }
    upsertNode({ ...node!, allowedPanelIps: parsed, agentPort: port }, { adminEdit: true });
    toast.success(`Firewall allowlist saved for ${nodeId}`, { important: true });
    onSaved();
  }

  return (
    <Card className={cn("rail overflow-hidden", open ? "rail-critical" : "rail-success")}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 bg-muted/10 px-4 py-3">
        <div className="flex items-center gap-3">
          <span className="text-xl leading-none"><CountryFlag code={node.country} /></span>
          <div>
            <div className="font-display text-sm font-semibold tracking-tight">
              {node.id} <span className="font-normal text-muted-foreground">· {node.tag}</span>
            </div>
            <div className="mono text-caption text-muted-foreground">
              {node.panelDomain} · {node.ip || "no ip"}
            </div>
          </div>
        </div>
        {open ? (
          <StatusChip status="expired" label="Control port open" icon={ShieldAlert} />
        ) : (
          <StatusChip
            status="active"
            label={`Panel-only · ${parsed.length} IP${parsed.length === 1 ? "" : "s"}`}
            icon={Lock}
          />
        )}
      </div>

      <div className="p-4">
        <div className="grid gap-3 md:grid-cols-[160px_1fr]">
          <div className="space-y-1">
            <Label className="stat-label">Control port</Label>
            <Input
              type="number"
              min={1}
              max={65535}
              value={port}
              onChange={(e) => setPort(Number(e.target.value))}
              className="mono"
            />
          </div>
          <div className="space-y-1">
            <Label className="stat-label">Allowed panel IPs (comma-separated, CIDR OK)</Label>
            <Input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="e.g. 203.0.113.10, 198.51.100.0/29"
              className="mono"
            />
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={save}>
            <Save className="size-3.5 mr-1.5" />
            Save allowlist
          </Button>
          <div className="text-caption text-muted-foreground">
            Baked into installer as{" "}
            <code className="mono rounded bg-muted/60 px-1 py-0.5">
              iptables -A AUTOSCRIPT_CTRL -s &lt;ip&gt; -p tcp --dport {port} -j ACCEPT
            </code>{" "}
            + final DROP.
          </div>
        </div>
      </div>
    </Card>
  );
}
