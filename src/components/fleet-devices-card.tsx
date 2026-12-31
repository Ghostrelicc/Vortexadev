// Which IP is on which node.
//
// An account can be online on several nodes at once (the IP limit is a single
// combined cap). The nodes report the client IPs they currently serve, so this
// card groups those live devices per node instead of showing one flat list.

import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronDown, ChevronUp, Router } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { CopyButton } from "@/components/copy-button";
import { useFleetIps, fleetDevices, fleetIpsForPlane } from "@/lib/fleet-ips-store";
import { formatBytes } from "@/lib/api";
import { usePresence, onlineSessionsForUser } from "@/lib/user-presence-store";
import { listNodes, cityLabel } from "@/lib/nodes-store";

function flagFor(cc?: string) {
  const c = (cc || "").trim().toUpperCase();
  if (c.length !== 2) return "🏳️";
  return String.fromCodePoint(...[...c].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65));
}

function ago(at: number) {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}

export function FleetDevicesCard({
  accountId,
  username,
  loginUsername,
  service,
}: {
  accountId: string;
  username: string;
  loginUsername?: string;
  service?: "ssh" | "zivpn" | "xray";
}) {
  const fleetIps = useFleetIps();
  const presence = usePresence();
  const [open, setOpen] = useState(true);
  const nodes = listNodes();

  const groups = useMemo(() => {
    const scoped = service
      ? onlineSessionsForUser(presence, username, loginUsername, service, [accountId])
          .filter((session) => session.ip)
          .map((session) => ({
            ip: session.ip as string,
            nodes: [session.onlineNodeId ?? session.nodeId],
            at: session.lastSeenAt,
            conns: 1,
          }))
      : [];
    // Match the Connected IPs card exactly: an SSH and an Xray account may
    // share a login name, but their devices must never be merged together.
    const { devices: allDevices } = fleetDevices(
      fleetIpsForPlane(fleetIps, service),
      accountId,
      username,
      loginUsername,
    );
    // Presence has one summary row per node/service, not one row per client.
    // Using it as the device source collapsed 100 live IPs into a single IP.
    // The fleet registry is the authoritative per-client list; merge presence
    // only as a fallback for a just-opened session not yet in that registry.
    const byIp = new Map(allDevices.map((device) => [device.ip, device]));
    // Presence is a per-node summary rather than a per-client registry. It is
    // only a fallback while the first fleet heartbeat is still in flight;
    // merging it into a populated registry made this card disagree with the
    // Connected IPs count above it.
    for (const device of allDevices.length ? [] : scoped) {
      const previous = byIp.get(device.ip);
      if (!previous) byIp.set(device.ip, device);
      else {
        previous.at = Math.max(previous.at, device.at);
        for (const node of device.nodes) if (!previous.nodes.includes(node)) previous.nodes.push(node);
      }
    }
    const devices = [...byIp.values()];
    const byNode = new Map<string, { ip: string; at: number; conns: number; up?: number; down?: number }[]>();
    for (const d of devices) {
      const keys = d.nodes.length ? d.nodes : ["unknown"];
      for (const k of keys) {
        const list = byNode.get(k) ?? [];
        const measured = d.measurementsByNode?.[k];
        list.push({ ip: d.ip, at: d.at, conns: Math.max(1, measured?.conns ?? d.conns ?? 1), up: measured ? measured.up : d.up, down: measured ? measured.down : d.down });
        byNode.set(k, list);
      }
    }
    return [...byNode.entries()]
      .map(([nodeId, ips]) => ({
        nodeId,
        node: nodes.find((n) => n.id === nodeId),
        ips: ips.sort((a, b) => b.at - a.at),
      }))
      .map((g) => ({ ...g, conns: g.ips.reduce((n, r) => n + r.conns, 0) }))
      .sort((a, b) => b.conns - a.conns);
  }, [fleetIps, presence, accountId, username, loginUsername, service, nodes]);

  const totalIps = groups.reduce((n, g) => n + g.ips.length, 0);
  const total = groups.reduce((n, g) => n + g.conns, 0);
  if (!groups.length) return null;

  return (
    <Card className="overflow-hidden border border-border/70">
      <Button
        variant="ghost"
        aria-expanded={open}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex h-auto w-full items-center gap-3 whitespace-normal rounded-none p-4 text-left transition-colors duration-200 hover:bg-muted/30"
      >
        <div className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
          <Router className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-display text-body font-semibold tracking-tight">Devices by node</h3>
            <Badge variant="outline" size="sm" className="border-primary/30 bg-primary/10 text-primary tabular-nums">
              {total} {total === 1 ? "device" : "devices"} · {totalIps} {totalIps === 1 ? "IP" : "IPs"} · {groups.length} {groups.length === 1 ? "node" : "nodes"}
            </Badge>
          </div>
        </div>
        {open ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
      </Button>

      {open && (
        <div className="space-y-2.5 border-t border-border/70 bg-background/40 p-3">
          {groups.map((g) => (
            <div key={g.nodeId} className="rounded-lg border border-border/70 bg-card/60 p-3">
              <div className="mb-2 flex items-center gap-2">
                <span className="text-caption leading-none">{flagFor(g.node?.country)}</span>
                {g.node ? (
                  <Link
                    to="/nodes/$id"
                    params={{ id: g.node.id }}
                    className="mono inline-flex items-center rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-micro font-medium text-primary transition-colors hover:bg-primary/16"
                  >
                    {g.node.id}
                  </Link>
                ) : (
                  <span className="mono text-micro text-muted-foreground">{g.nodeId}</span>
                )}
                {g.node && cityLabel(g.node.city, g.node.seq) && (
                  <span className="text-micro font-medium text-muted-foreground">
                    {g.node.country} · {cityLabel(g.node.city, g.node.seq)}
                  </span>
                )}
                <span className="ml-auto text-caption tabular-nums text-muted-foreground">
                  {g.conns} {g.conns === 1 ? "device" : "devices"}
                </span>
              </div>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {g.ips.map((r) => (
                  <div
                    key={`${g.nodeId}-${r.ip}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-background/50 px-2 py-1.5 transition-colors duration-200 hover:border-border"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-success" />
                      <span className="mono truncate text-caption text-foreground">{r.ip}</span>
                      {r.conns > 1 && (
                        <Badge variant="outline" size="xs" className="shrink-0 tabular-nums">
                          ×{r.conns}
                        </Badge>
                      )}
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {(r.down !== undefined || r.up !== undefined) && (
                        <span className="text-micro tabular-nums text-muted-foreground">
                          <span className="text-primary">↓{formatBytes(r.down ?? 0, 1)}</span>
                          {" · "}
                          <span className="text-success">↑{formatBytes(r.up ?? 0, 1)}</span>
                        </span>
                      )}
                      <span className="text-caption tabular-nums text-muted-foreground">{ago(r.at)}</span>
                      <CopyButton variant="ghost" size="icon" iconOnly title="Copy IP" text={r.ip} />
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
