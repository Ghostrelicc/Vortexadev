import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { toast } from "@/lib/toast";
import { AlertTriangle, RefreshCw, Copy, Trash2 } from "lucide-react";
import { restartNodeService, type NodeRow } from "@/lib/nodes-store";

const SERVICES = [
  { id: "xray", label: "Restart Xray" },
  { id: "ssh", label: "Restart SSH" },
  { id: "zivpn", label: "Restart ZIVPN" },
  { id: "nginx", label: "Restart nginx" },
] as const;

/**
 * Per-node maintenance. VPN service control used to live in panel settings and
 * hit the master only — it now targets whichever node you are looking at.
 */
export function NodeMaintenanceCard({ row }: { row: NodeRow }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [purgeVpn, setPurgeVpn] = useState(false);
  const panel = typeof window !== "undefined" ? window.location.origin : "https://panel.example.com";
  const cmd = `curl -fsSL ${panel}/api/public/node-uninstall | sudo ${purgeVpn ? "PURGE_VPN=1 " : ""}bash`;

  const run = async (svc: (typeof SERVICES)[number]["id"]) => {
    setBusy(svc);
    const res = await restartNodeService(row, svc);
    setBusy(null);
    if (res.ok) toast.success(`${svc} restarted on ${row.id} · ${res.detail}`, { important: true });
    else toast.error(`${svc}: ${res.detail}`);
  };

  return (
    <Card className="border-destructive/40 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <AlertTriangle className="h-4 w-4 text-destructive" />
        <h2 className="font-display text-lg text-destructive">Danger zone</h2>
        <Badge variant="outline" className="mono text-xs">{row.id}</Badge>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        Restart core services on this node only. Sessions on this node drop for a few seconds.
        Certificates are reissued from the network card above.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {SERVICES.map((s) => (
          <Button
            key={s.id}
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() => run(s.id)}
          >
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${busy === s.id ? "animate-spin" : ""}`} />
            {s.label}
          </Button>
        ))}
      </div>

      {/* ── Uninstall from the VPS ─────────────────────────────────────── */}
      <div className="mt-5 rounded-xl border border-destructive/40 bg-destructive/5 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Trash2 className="h-4 w-4 text-destructive" />
          <h3 className="font-display text-sm font-semibold tracking-tight text-destructive">Uninstall node from the server</h3>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Run this on the VPS over SSH. It stops and removes the agent, its systemd units and
          <span className="mono"> /opt/autoscript-node</span>. SSH access itself is never touched, so you keep your way in.
        </p>

        <div className="mt-3 flex items-center gap-2">
          <Switch id={`purge-${row.id}`} checked={purgeVpn} onCheckedChange={setPurgeVpn} />
          <Label htmlFor={`purge-${row.id}`} className="text-xs">
            Also purge the VPN stack (Xray, ZIVPN, nginx vhost, TLS certs)
          </Label>
        </div>

        <div className="mono mt-3 flex items-start gap-2 rounded-lg border border-border/60 bg-background/60 p-3 text-xs break-all">
          <code className="flex-1">{cmd}</code>
          <Button
            size="icon"
            variant="ghost"
            className="h-6 w-6 shrink-0"
            onClick={() => { navigator.clipboard.writeText(cmd); toast.success("Uninstall command copied", { important: true }); }}
          >
            <Copy className="h-3.5 w-3.5" />
          </Button>
        </div>

        <p className="mt-2 text-xs text-muted-foreground">
          After the script finishes, delete the node from the Nodes list so the panel stops routing users to it.
        </p>
      </div>
    </Card>
  );
}
