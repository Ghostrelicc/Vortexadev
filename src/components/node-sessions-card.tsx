import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Users, Globe, ChevronDown, Monitor } from "lucide-react";
import type { NodeSessionRow } from "@/lib/node-sessions-store";
import { cn } from "@/lib/utils";

function ago(since: number): string {
  if (!since) return "—";
  const secs = Math.max(0, Math.floor(Date.now() / 1000 - since));
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m`;
  if (secs < 86_400) return `${Math.floor(secs / 3600)}h`;
  return `${Math.floor(secs / 86_400)}d`;
}

function svcColor(service: string): string {
  if (service === "ssh") return "text-success-foreground border-success/30 bg-success/10";
  if (service === "zivpn") return "text-warning-foreground border-warning/30 bg-warning/10";
  return "text-primary border-primary/30 bg-primary/10";
}

const PROTO_LABEL: Record<string, string> = {
  vless: "VLESS", vmess: "VMess", trojan: "Trojan", ssh: "SSH", zivpn: "ZiVPN",
};
const TRANSPORT_LABEL: Record<string, string> = {
  tcp: "TCP", ws: "WS", xhttp: "xHTTP", httpupgrade: "HTTPUpgrade", grpc: "gRPC",
};

/** "VLESS WS" — the protocol and the transport the client is actually on. */
function connLabel(s: NodeSessionRow): string {
  const proto = (s.protocol || s.service || "").toLowerCase();
  const transport = (s.transport || "").toLowerCase();
  const p = PROTO_LABEL[proto] ?? (proto ? proto.toUpperCase() : "");
  const t = TRANSPORT_LABEL[transport] ?? (transport ? transport.toUpperCase() : "");
  return [p, t].filter(Boolean).join(" ") || "—";
}

export function NodeSessionsCard({
  sessions, nodeLabel, loading = false,
}: {
  sessions: NodeSessionRow[];
  source: "node" | "panel";
  nodeLabel: string;
  loading?: boolean;
}) {
  const ips = new Set(sessions.map((s) => s.ip).filter(Boolean));
  const [open, setOpen] = useState(true);

  return (
    <Card className="overflow-hidden">
      <div 
        className="flex cursor-pointer items-center justify-between px-5 py-4 transition-colors hover:bg-muted/30"
        onClick={() => setOpen((v) => !v)}
      >
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Users className="h-4 w-4" />
          </div>
          <div>
            <h3 className="font-display text-sm font-semibold tracking-tight text-foreground">Active sessions on {nodeLabel}</h3>
            <div className="mt-0.5 text-[10px] text-muted-foreground/80">
              {loading ? "Loading…" : `${sessions.length} session${sessions.length === 1 ? "" : "s"} · ${ips.size} IP${ips.size === 1 ? "" : "s"}`}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <Badge variant="outline" className="mono gap-1.5 rounded-md border-success/30 bg-success/5 text-success-foreground px-2 py-0.5">
            <div className="h-1.5 w-1.5 rounded-full bg-success animate-pulse" />
            Live
          </Badge>
          <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform duration-200", open && "rotate-180")} />
        </div>
      </div>

      <div className={cn("grid transition-all duration-300", open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
        <div className="overflow-hidden">
          <div className="border-t border-border/50">
            {loading && sessions.length === 0 ? (
              <div className="p-5 space-y-3">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="flex animate-pulse gap-4">
                    <div className="h-8 w-8 rounded bg-muted/40" />
                    <div className="h-8 flex-1 rounded bg-muted/30" />
                    <div className="h-8 w-20 rounded bg-muted/20" />
                  </div>
                ))}
              </div>
            ) : sessions.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 px-5 text-center bg-muted/10">
                <Monitor className="h-10 w-10 text-muted-foreground/30 mb-3" />
                <p className="text-[11px] font-medium text-muted-foreground">No active sessions</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-muted/20">
                      <th className="px-5 py-2.5 text-[10px] font-medium text-muted-foreground border-b border-border/40">Account</th>
                      <th className="px-5 py-2.5 text-[10px] font-medium text-muted-foreground border-b border-border/40">Client IP</th>
                      <th className="px-5 py-2.5 text-[10px] font-medium text-muted-foreground border-b border-border/40">Protocol</th>
                      <th className="px-5 py-2.5 text-[10px] font-medium text-muted-foreground border-b border-border/40 text-right">Seen</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/30">
                    {sessions.map((s, i) => (
                      <tr key={`${s.user}-${s.ip}-${s.protocol}-${i}`} className="hover:bg-muted/20 transition-colors group">
                        <td className="px-5 py-3 whitespace-nowrap">
                          {s.accountId ? (
                            <Link to="/accounts/$id" params={{ id: s.accountId }} className="mono text-xs font-bold text-primary hover:underline">
                              {s.user || "—"}
                            </Link>
                          ) : (
                            <span className="mono text-xs font-bold">{s.user || "—"}</span>
                          )}
                        </td>
                        <td className="px-5 py-3 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <Globe className="h-3.5 w-3.5 text-muted-foreground/60" />
                            <span className="mono text-xs tabular-nums text-foreground/80">{s.ip || "—"}</span>
                          </div>
                        </td>
                        <td className="px-5 py-3 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <Badge variant="outline" className={cn("mono rounded text-[10px] font-bold py-0 px-1.5", svcColor(s.service))}>
                              {connLabel(s)}
                            </Badge>
                          </div>
                        </td>
                        <td className="px-5 py-3 text-right whitespace-nowrap">
                          <span className="mono text-xs tabular-nums text-muted-foreground font-medium">{ago(s.since)}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}
