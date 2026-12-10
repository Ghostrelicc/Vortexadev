import { SectionCard } from "@/components/patterns/section-card";
import { Badge } from "@/components/ui/badge";
import { Server, Wifi, WifiOff, Clock, MapPin } from "lucide-react";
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
        <span className="text-[11px] text-muted-foreground">
          {online ? "Current session" : shown.length ? "Most recent session" : "No sessions yet"}
        </span>
      }
      className="h-full"
      compact
      bodyClassName="space-y-2"
      meta={
        <Badge
          variant="outline"
          className={
            online
              ? "gap-1 rounded-md border-success/30 bg-success/5 px-1.5 py-0.5 text-[10px] font-medium text-success"
              : "gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
          }
        >
          {online ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
          {online ? "connected" : "no active connection"}
        </Badge>
      }
    >
      {!shown.length ? (
        <p className="text-xs text-muted-foreground">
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
    <div className="rounded-lg border border-border/70 bg-muted/10 p-2.5">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Server className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="mono truncate text-[13px] font-semibold">
            {row.onlineNodeId ?? row.nodeId}
          </span>
          {row.estimated ? (
            <Badge
              variant="outline"
              className="shrink-0 border-warning/40 px-1 py-0 text-[10px] text-warning"
            >
              est.
            </Badge>
          ) : null}
        </div>
        <span
          className={`mono shrink-0 text-[11px] font-medium tabular-nums ${
            live ? "text-success" : "text-muted-foreground"
          }`}
        >
          {live
            ? `up ${fmtDuration(now - (row.connectedAt ?? row.lastSeenAt))}`
            : `${fmtAgo(now - row.lastSeenAt)} ago`}
        </span>
      </div>

      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 sm:grid-cols-3">
        <Detail icon={MapPin} label={live ? "IP" : "Last IP"} value={row.ip || "—"} />
        <Detail label="Protocol" value={row.protocol || "—"} />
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
      <dt className="flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
        {Icon && <Icon className="h-3 w-3 shrink-0" />}
        <span className="truncate">{label}</span>
      </dt>
      <dd className="mono mt-0.5 truncate text-[12px] text-foreground" title={value}>
        {value}
      </dd>
    </div>
  );
}

