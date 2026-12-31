import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ProtocolBadge, protocolKey } from "@/components/ui/protocol-badge";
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

const TRANSPORT_LABEL: Record<string, string> = {
  tcp: "TCP",
  ws: "WS",
  xhttp: "xHTTP",
  httpupgrade: "HTTPUpgrade",
  grpc: "gRPC",
  reality: "REALITY",
};

/** The transport the client is actually on ("ws", "xhttp", …) — the protocol
 *  itself is rendered by the shared ProtocolBadge so the tag matches the rest
 *  of the panel (Xray fallback sessions get the muted generic tag). */
function transportLabel(s: NodeSessionRow): string {
  const raw = (s.transport || "").toLowerCase();
  return TRANSPORT_LABEL[raw] ?? (raw && raw !== "xray" ? raw.toUpperCase() : "");
}

function fallbackLabel(s: NodeSessionRow): string {
  const proto = (s.protocol || "").toLowerCase();
  const svc = (s.service || "").toLowerCase();
  return proto && proto !== "xray" ? proto : svc || "xray";
}

export function NodeSessionsCard({
  sessions,
  nodeLabel,
  loading = false,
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
        className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/30"
        onClick={() => setOpen((v) => !v)}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
            <Users className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h3 className="truncate font-display text-body font-semibold tracking-tight text-foreground">
              Active sessions on {nodeLabel}
            </h3>
            <div className="mt-0.5 text-caption text-muted-foreground">
              {loading
                ? "Loading…"
                : `${sessions.length} session${sessions.length === 1 ? "" : "s"} · ${ips.size} IP${ips.size === 1 ? "" : "s"}`}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Badge
            variant="success"
            size="sm"
            dot
            dotGlow={!loading}
            pulse={loading}
            className={cn(loading && "opacity-60")}
          >
            {loading ? "Loading" : "Live"}
          </Badge>
          <span className="grid h-7 w-7 place-items-center rounded-md text-muted-foreground">
            <ChevronDown
              className={cn("h-4 w-4 transition-transform duration-200", open && "rotate-180")}
            />
          </span>
        </div>
      </div>

      <div className={cn("grid transition-all duration-300", open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
        <div className="overflow-hidden">
          <div className="border-t border-border/70">
            {loading && sessions.length === 0 ? (
              <div className="space-y-3 p-4">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="flex animate-pulse gap-4">
                    <div className="h-8 w-8 rounded bg-muted/40" />
                    <div className="h-8 flex-1 rounded bg-muted/30" />
                    <div className="h-8 w-20 rounded bg-muted/20" />
                  </div>
                ))}
              </div>
            ) : sessions.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-5 py-12 text-center">
                <Monitor className="mb-3 h-8 w-8 text-muted-foreground/40" />
                <p className="text-caption font-medium text-muted-foreground">No active sessions</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-border/70 bg-card-elevated">
                      <th className="px-4 py-2.5 text-micro font-semibold uppercase tracking-wide text-muted-foreground">Account</th>
                      <th className="px-4 py-2.5 text-micro font-semibold uppercase tracking-wide text-muted-foreground">Client IP</th>
                      <th className="px-4 py-2.5 text-micro font-semibold uppercase tracking-wide text-muted-foreground">Protocol</th>
                      <th className="px-4 py-2.5 text-right text-micro font-semibold uppercase tracking-wide text-muted-foreground">Seen</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/50">
                    {sessions.map((s, i) => {
                      const label = fallbackLabel(s);
                      // Only treat it as a specific protocol when we know one;
                      // service-level fallbacks ("xray") still get a name.
                      const known = protocolKey(label) !== "unknown";
                      const tr = transportLabel(s);
                      return (
                        <tr
                          key={`${s.user}-${s.ip}-${s.protocol}-${i}`}
                          className="transition-colors duration-200 hover:bg-muted/25"
                        >
                          <td className="whitespace-nowrap px-4 py-2.5">
                            {s.accountId ? (
                              <Link
                                to="/accounts/$id"
                                params={{ id: s.accountId }}
                                className="text-body-sm font-medium text-foreground transition-colors hover:text-primary hover:underline"
                              >
                                {s.user || "—"}
                              </Link>
                            ) : (
                              <span className="text-body-sm font-medium text-foreground">{s.user || "—"}</span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5">
                            <div className="flex items-center gap-1.5">
                              <Globe className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60" />
                              <span className="mono text-caption tabular-nums text-foreground/85">{s.ip || "—"}</span>
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5">
                            <div className="flex items-center gap-1.5">
                              {known ? (
                                <ProtocolBadge protocol={label} size="sm" dot={false} />
                              ) : (
                                <ProtocolBadge
                                  protocol={label}
                                  label={label.toUpperCase()}
                                  size="sm"
                                  dot={false}
                                />
                              )}
                              {tr && (
                                <span className="mono rounded border border-border/70 bg-background/50 px-1.5 py-0.5 text-micro uppercase tracking-wide text-muted-foreground">
                                  {tr}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-right">
                            <span className="mono text-caption tabular-nums text-muted-foreground">{ago(s.since)}</span>
                          </td>
                        </tr>
                      );
                    })}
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
