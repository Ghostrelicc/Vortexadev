import { SectionCard } from "@/components/patterns/section-card";
import { Badge, StatusChip } from "@/components/ui/badge";
import { ProtocolBadge } from "@/components/ui/protocol-badge";
import { Server, Clock, MapPin } from "lucide-react";
import {
  usePresence,
  sessionsForUser,
  fmtAgo,
  fmtDuration,
  type PresenceRow,
} from "@/lib/user-presence-store";

/** Where the user is connected right now — one card per node, so a user
 *  connected through two nodes at once shows both IPs instead of whichever
 *  heartbeat happened to be processed last. */
export function LastConnectedCard({
  username,
  loginUsername,
  onlineNow,
  since = 0,
  service,
  accountIds,
}: {
  username: string;
  loginUsername?: string;
  onlineNow?: number;
  /** Only show sessions of this service group. Two accounts may share a
   *  username (one SSH, one Xray) — without this the SSH session leaked into
   *  the Xray account's card. */
  service?: "ssh" | "zivpn" | "xray";
  /** Account creation time. Sessions observed before the account existed
   *  belong to a DELETED user that happened to reuse this username — never
   *  show them, or the new account inherits the old one's history.
   *  A 24-hour grace period is applied to tolerate clock skew and the rare
   *  case where the creation timestamp is refreshed by a panel update. */
  since?: number;
  /** Panel id / UUID of this account — keeps a same-named sibling account's
   *  sessions out of this card. */
  accountIds?: Array<string | undefined>;
}) {
  const presence = usePresence();
  const sinceWithGrace = since ? since - 24 * 60 * 60 * 1000 : 0;
  const rows = sessionsForUser(presence, username, loginUsername, service, accountIds)
    .filter((r) => !sinceWithGrace || (r.lastSeenAt ?? 0) >= sinceWithGrace);
  const liveRows = rows.filter((r) => r.onlineNodeId);
  // While the user is live somewhere, only show the live nodes. Once fully
  // offline, fall back to the single most recent row ("last connected").
  const shown = liveRows.length ? liveRows : rows.slice(0, 1);
  const online = liveRows.length > 0 || (onlineNow ?? 0) > 0;

  return (
    <SectionCard
      icon={Server}
      title={liveRows.length > 1 ? `Connected nodes (${liveRows.length})` : "Last connected node"}
      subtitle={
        <span className="text-caption text-muted-foreground">
          {online ? "Current session" : shown.length ? "Most recent session" : "No sessions yet"}
        </span>
      }
      className="h-full"
      compact
      bodyClassName="space-y-2"
      meta={
        online ? (
          <StatusChip status="online" size="sm" label={`${liveRows.length || onlineNow || 1} live`} />
        ) : (
          <Badge
            variant="outline"
            size="sm"
            dot
            className="border-muted-foreground/20 text-muted-foreground [&>span:first-child]:bg-muted-foreground/50"
          >
            No active connection
          </Badge>
        )
      }
    >
      {!shown.length ? (
        <p className="text-caption text-muted-foreground">
          No connection recorded yet — this account has never established a tunnel.
        </p>
      ) : (
        <div className="space-y-2">
          {shown.map((row) => (
            <SessionRow key={`${row.nodeId}::${row.user}`} row={row} />
          ))}
        </div>
      )}
    </SectionCard>
  );
}

function SessionRow({ row }: { row: PresenceRow }) {
  const now = Date.now();
  const live = !!row.onlineNodeId;

  return (
    <div className="rounded-lg border border-border/70 bg-background/40 p-2.5 transition-colors duration-200 hover:border-border">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Server className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="mono truncate text-body-sm font-semibold text-foreground">
            {row.onlineNodeId ?? row.nodeId}
          </span>
          {row.estimated ? (
            <Badge variant="outline" size="xs" className="shrink-0 border-warning/40 text-warning">
              est.
            </Badge>
          ) : null}
        </div>
        <span
          className={`mono inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-caption font-medium tabular-nums ${
            live
              ? "border-success/25 bg-success/10 text-success"
              : "border-border/70 bg-muted/30 text-muted-foreground"
          }`}
        >
          {live && <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-success online-dot-glow" />}
          {live
            ? `up ${fmtDuration(now - (row.connectedAt ?? row.lastSeenAt))}`
            : `${fmtAgo(now - row.lastSeenAt)} ago`}
        </span>
      </div>

      <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
        <Detail icon={MapPin} label={live ? "IP" : "Last IP"} value={row.ip || "—"} />
        <div className="min-w-0">
          <dt className="flex items-center gap-1 text-micro font-semibold uppercase tracking-wide text-muted-foreground">
            <span className="truncate">Protocol</span>
          </dt>
          <dd className="mt-1">
            {row.protocol ? (
              <ProtocolBadge
                protocol={row.protocol}
                label={row.protocol.toLowerCase() === "xray" ? "Xray" : undefined}
                size="xs"
              />
            ) : (
              <span className="mono text-caption text-muted-foreground">—</span>
            )}
          </dd>
        </div>
        <Detail
          icon={Clock}
          label="Last seen"
          value={new Date(row.lastSeenAt).toLocaleString()}
          className="col-span-2 sm:col-span-1"
        />
      </dl>
    </div>
  );
}

function Detail({
  icon: Icon,
  label,
  value,
  className,
}: {
  icon?: typeof Server;
  label: string;
  value: string;
  className?: string;
}) {
  return (
    <div className={`min-w-0 ${className ?? ""}`}>
      <dt className="flex items-center gap-1 text-micro font-semibold uppercase tracking-wide text-muted-foreground">
        {Icon && <Icon className="h-3 w-3 shrink-0" />}
        <span className="truncate">{label}</span>
      </dt>
      <dd className="mono mt-0.5 truncate text-caption text-foreground" title={value}>
        {value}
      </dd>
    </div>
  );
}
