// Real network-interface inventory for a node.
// Every number here comes straight from the node kernel (/proc/net/dev +
// driver link state) via the agent heartbeat — nothing is estimated.

import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Network, Download, Upload, Gauge } from "lucide-react";
import { EmptyState } from "@/components/patterns/empty-state";

export interface NicStat {
  name?: string;
  up?: boolean;
  speedMbps?: number;
  mtu?: number;
  duplex?: string;
  ip?: string;
  rxBytes?: number;
  txBytes?: number;
  rxBps?: number;
  txBps?: number;
  errIn?: number;
  errOut?: number;
  dropIn?: number;
  dropOut?: number;
}

function fmtBytes(n: number): string {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB", "PB"];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return `${v.toFixed(v < 10 ? 2 : 1)} ${u[i]}`;
}
function fmtBps(bps: number): string {
  if (!bps) return "0 bps";
  const u = ["bps", "Kbps", "Mbps", "Gbps"];
  let i = 0; let v = bps;
  while (v >= 1000 && i < u.length - 1) { v /= 1000; i += 1; }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
}

export function NodeNicsCard({
  nics,
  nodeLabel,
  vpsRxBytes = 0,
  vpsTxBytes = 0,
  trafficLimitGiB = 0,
}: {
  nics: NicStat[];
  nodeLabel: string;
  /** Panel-persisted cumulative RX across every physical NIC of this VPS.
   *  Survives reboots and NIC counter resets, unlike the raw /proc/net/dev
   *  value on each row. This is what the user sees as "VPS all-time" — it
   *  reflects everything the VPS has moved on its real uplink, not what any
   *  VPN interface (tun/wg) carried. */
  vpsRxBytes?: number;
  vpsTxBytes?: number;
  /** Billing cap in GiB. Providers meter total physical NIC traffic, not the
   *  VPN portion, so the quota belongs to this card. 0 = unlimited plan. */
  trafficLimitGiB?: number;
}) {
  const list = (nics ?? []).filter((n) => n.name);
  const vpsRx = Math.max(0, Number(vpsRxBytes) || 0);
  const vpsTx = Math.max(0, Number(vpsTxBytes) || 0);
  const vpsTotal = vpsRx + vpsTx;
  const limitBytes = Math.max(0, Number(trafficLimitGiB) || 0) * 1024 ** 3;
  const quotaPct = limitBytes ? Math.min(100, (vpsTotal / limitBytes) * 100) : 0;
  const quotaTone = quotaPct >= 100 ? "bg-destructive" : quotaPct >= 80 ? "bg-warning" : "bg-success";

  return (
    <Card className="p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Network className="h-3.5 w-3.5" />
          <span className="text-caption font-medium">Network interfaces · {nodeLabel}</span>
        </div>
        <Badge variant="outline" className="text-micro">
          kernel counters
        </Badge>
      </div>

      {(vpsTotal > 0 || limitBytes > 0) && (
        <div className="mt-3 rounded-lg border border-border/60 bg-muted/10 p-3">
          <div className="flex items-center justify-between text-micro font-medium text-muted-foreground">
            <span>VPS all-time traffic</span>
            <span>billed by provider · reset-safe</span>
          </div>
          <div className="mono mt-1.5 grid grid-cols-3 gap-2 text-xs tabular-nums">
            <div className="flex items-center gap-1 text-primary">
              <Download className="h-3 w-3" /> RX {fmtBytes(vpsRx)}
            </div>
            <div className="flex items-center gap-1 text-destructive">
              <Upload className="h-3 w-3" /> TX {fmtBytes(vpsTx)}
            </div>
            <div className="text-right text-foreground">Total {fmtBytes(vpsTotal)}</div>
          </div>
          {limitBytes > 0 ? (
            <div className="mt-2">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted/40">
                <div className={`h-full rounded-full ${quotaTone}`} style={{ width: `${quotaPct}%` }} />
              </div>
              <div className="mono mt-1 flex items-center justify-between text-caption tabular-nums text-muted-foreground">
                <span>{quotaPct.toFixed(1)}% of {fmtBytes(limitBytes)} plan cap</span>
                <span>{fmtBytes(Math.max(0, limitBytes - vpsTotal))} remaining</span>
              </div>
            </div>
          ) : (
            <div className="mt-2 text-caption font-medium text-muted-foreground">
              Unlimited plan — no NIC cap set
            </div>
          )}
        </div>
      )}

      {list.length === 0 ? (
        <EmptyState
          inset
          icon={Network}
          title="No interface data yet"
          description="The node agent reports NIC stats on its next heartbeat."
          className="mt-4"
        />
      ) : (
        <div className="mt-3 space-y-2">
          {list.map((n) => {
            const link = Number(n.speedMbps ?? 0);
            const rxBps = Number(n.rxBps ?? 0);
            const txBps = Number(n.txBps ?? 0);
            // Utilisation vs. the real driver-reported link speed (skip when unknown).
            const capBps = link > 0 ? link * 1_000_000 : 0;
            const pct = capBps ? Math.min(100, Math.round(((rxBps + txBps) / capBps) * 100)) : 0;
            const errs = Number(n.errIn ?? 0) + Number(n.errOut ?? 0);
            const drops = Number(n.dropIn ?? 0) + Number(n.dropOut ?? 0);
            return (
              <div key={n.name} className="rounded-lg border border-border/60 bg-muted/10 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${n.up ? "bg-success" : "bg-destructive"}`} />
                  <span className="mono text-caption font-medium">{n.name}</span>
                  {n.ip && <span className="mono text-xs text-muted-foreground">{n.ip}</span>}
                  <Badge variant="outline" className="mono text-xs">
                    {link > 0 ? `${link >= 1000 ? `${link / 1000} Gbps` : `${link} Mbps`} link` : "link speed n/a"}
                  </Badge>
                  {n.duplex && n.duplex !== "unknown" && (
                    <Badge variant="outline" className="mono text-xs">{n.duplex} duplex</Badge>
                  )}
                  {!!n.mtu && <Badge variant="outline" className="mono text-xs">MTU {n.mtu}</Badge>}
                </div>

                <div className="mono mt-2 grid grid-cols-2 gap-2 text-xs tabular-nums sm:grid-cols-4">
                  <div className="flex items-center gap-1 text-primary" title="Live receive rate">
                    <Download className="h-3 w-3" /> {fmtBps(rxBps)}
                  </div>
                  <div className="flex items-center gap-1 text-destructive" title="Live transmit rate">
                    <Upload className="h-3 w-3" /> {fmtBps(txBps)}
                  </div>
                  <div className="text-muted-foreground" title="Lifetime received">
                    RX {fmtBytes(Number(n.rxBytes ?? 0))}
                  </div>
                  <div className="text-muted-foreground" title="Lifetime transmitted">
                    TX {fmtBytes(Number(n.txBytes ?? 0))}
                  </div>
                </div>

                {capBps > 0 && (
                  <div className="mt-2">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted/40">
                      <div
                        className={`h-full rounded-full ${pct >= 85 ? "bg-destructive" : pct >= 60 ? "bg-warning" : "bg-success"}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="mono mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                      <Gauge className="h-3 w-3" /> {pct}% of link used
                    </div>
                  </div>
                )}

                {(errs > 0 || drops > 0) && (
                  <div className="mono mt-2 text-xs text-warning">
                    {errs} errors · {drops} drops
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
