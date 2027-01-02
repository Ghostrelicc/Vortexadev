import { CountryFlag } from "@/components/ui/country-flag";
import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Server, Activity, ChevronRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { CardHeaderHint, CardHeaderRow } from "@/components/patterns/card-header";
import { EmptyState } from "@/components/patterns/empty-state";
import { ProtocolBadge } from "@/components/ui/protocol-badge";

import { useNodes, cityLabel, liveStatus, type NodeProtocol } from "@/lib/nodes-store";
import { getScope, onScopesChanged } from "@/lib/account-node-scope-store";
import { scopeAllowsNodeRef } from "@/lib/account-scope-match";
import { useNodeUserTotals, accountNodeBytes } from "@/lib/node-user-usage-store";
import { useUserActivity } from "@/lib/user-activity-store";
import { formatBytes } from "@/lib/api";
import { useAppliedFleet, isAccountPushedToNode } from "@/lib/node-applied-client";
import { accountDelivery } from "@/lib/node-delivery";
import { deliveryPendingLabel } from "@/lib/node-applied-reports";

function bps(v: number) {
  if (!v) return "0 bps";
  const u = ["bps", "Kbps", "Mbps", "Gbps"];
  let i = 0, n = v;
  while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}

export function AssignedNodesCard({
  accountId,
  accountUuid,
  uuid,
  planNodeIds,
  username,
  loginUsername,
  protocol,
}: {
  accountId: string;
  /** Stable identity aliases: scopes saved by older builds may be keyed by
   *  either one, and the browser lookup must resolve the same set the panel
   *  server does. */
  accountUuid?: string;
  uuid?: string;
  /** Server-reported assignment fallback for accounts whose scope only lives
   *  in plan_node_ids (bot/purchased/legacy accounts). */
  planNodeIds?: string[];
  username: string;
  loginUsername?: string;
  protocol?: string;
}) {
  const [scopeVersion, setScopeVersion] = useState(0);
  useEffect(() => onScopesChanged(() => setScopeVersion((v) => v + 1)), []);
  const totals = useNodeUserTotals();
  const activity = useUserActivity(username, loginUsername);
  const nodes = useNodes();
  // Same server-durable source the node pages read: "assigned" is admin intent,
  // "pushed" is what the node confirmed. The account page must not claim a node
  // is serving this account when delivery never landed.
  const applied = useAppliedFleet();
  const planKey = planNodeIds?.join(",") ?? "";
  const scopeRef = useMemo(
    () => ({ id: accountId, accountUuid, uuid, planNodeIds: planKey ? planNodeIds : undefined }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [accountId, accountUuid, uuid, planKey],
  );

  const scope = useMemo(() => getScope(scopeRef), [scopeRef, scopeVersion]);
  const rows = useMemo(() => {
    const allowed = nodes.filter((n) => scopeAllowsNodeRef(scope, n));
    return allowed.map((n) => {
      const bytes = accountNodeBytes(totals, n.id, protocol, username, loginUsername, accountId);
      return {
        node: n,
        bytes,
        delivery: accountDelivery(applied.byNode.get(n.id), { id: accountId, username: loginUsername || username, protocol }),
        pendingLabel: deliveryPendingLabel(applied.byNode.get(n.id)),
        // Match on the account id first; the username fallback tries both the
        // panel username and the SSH login name, which differ per protocol.
        pushed:
          isAccountPushedToNode(applied.byNode.get(n.id), { id: accountId, username, protocol }) ||
          isAccountPushedToNode(applied.byNode.get(n.id), {
            id: accountId,
            username: loginUsername,
            protocol,
          }),
        live: activity.nodes.includes(n.id),
        rate: activity.bpsByNode[n.id] ?? 0,
        status: liveStatus(n),
      };
    }).sort((a, b) => Number(b.live) - Number(a.live) || b.bytes - a.bytes);
  }, [scope, accountId, nodes, totals, activity, username, loginUsername, protocol, applied.byNode]);
  const pushedCount = rows.filter((r) => r.pushed).length;

  const protoList = (scope.protocols ?? []) as NodeProtocol[];

  return (
    <Card className="overflow-hidden">
      <CardHeaderRow
        icon={Server}
        title="Assigned nodes"
        subtitle={
          <>
            <Badge variant="secondary" size="sm" className="rounded-md font-mono text-micro">
              {rows.length} assigned · {pushedCount} pushed
            </Badge>
            {pushedCount < rows.length ? (
              <Badge variant="warning" size="sm" className="rounded-md text-micro">
                {rows.length - pushedCount} unconfirmed
              </Badge>
            ) : null}
            <div className="flex flex-wrap items-center gap-1.5">
              {(protoList.length
                ? protoList
                : [String(protocol ?? "all")]
              ).map((p) => (
                <ProtocolBadge key={p} protocol={p} size="xs" />
              ))}
            </div>
          </>
        }
      />

      {rows.length === 0 ? (
        <div className="p-4">
          <EmptyState
            inset
            icon={Server}
            title="No nodes assigned"
            className="border-border/60"
          />
        </div>
      ) : (
        <div className="divide-y divide-border/50">
          {rows.map(({ node, bytes, live, rate, status, pushed, delivery, pendingLabel }) => (
            <Link
              key={node.id}
              to="/nodes/$id"
              params={{ id: node.id }}
              className="group flex items-center justify-between gap-4 px-5 py-3 transition-colors hover:bg-muted/30"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="text-lg"><CountryFlag code={node.country} /></span>
                <div className="min-w-0">
                  <div className="truncate font-mono text-xs font-bold transition-colors group-hover:text-primary">
                    {node.id}
                  </div>
                  <div className="truncate text-micro font-medium text-muted-foreground">
                    {cityLabel(node.city, node.seq)} · {status}
                  </div>
                </div>
              </div>
              {/* Fixed-width trailing columns + tabular figures: live rates and
                  totals change length as they tick, and a fluid layout made the
                  whole row jitter on every poll. */}
              <div className="flex items-center gap-3">
                <div className="flex min-w-[92px] justify-end">
                  {!pushed && (
                    <Badge
                      variant="warning"
                      className="rounded-md px-2 py-0.5 text-micro"
                      title={delivery === "failed" ? "The latest account delivery attempt failed" : "Waiting for an actual account delivery confirmation from this node"}
                    >
                      {delivery === "failed" ? "delivery failed" : pendingLabel}
                    </Badge>
                  )}
                  {live && (
                    <Badge variant="outline" className="gap-1.5 rounded-md border-success/30 bg-success/5 px-2 py-0.5 text-success">
                      <span className="h-1.5 w-1.5 rounded-full bg-success" />
                      <span className="font-mono text-micro tabular-nums">{bps(rate)}</span>
                    </Badge>
                  )}
                </div>
                <div className="min-w-[76px] text-right">
                  <div className="font-mono text-xs font-medium tabular-nums">{formatBytes(bytes)}</div>
                  <div className="text-micro font-medium text-muted-foreground">Data</div>
                </div>
                <ChevronRight className="h-4 w-4 text-muted-foreground/50 transition-colors group-hover:text-primary" />
              </div>
            </Link>
          ))}
        </div>
      )}
    </Card>
  );
}

