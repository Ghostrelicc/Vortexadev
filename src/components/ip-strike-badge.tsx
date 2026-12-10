// "IP Strike" badge for an account card/row.
//
// Visible for exactly as long as the strike is live: it renders while an
// offending IP is still banned or the cooldown is still running, and it
// removes itself the moment either expires or an admin clears the strike —
// the countdown re-renders every second and the feed drops the row on clear.

import { ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { fmtRemaining, ipStrikeFor, strikeRemainingMs, useIpStrikes } from "@/lib/ip-strike-store";

export function IpStrikeBadge({
  names,
  className = "",
}: {
  /** every identity this account may be keyed by (id, username, login name) */
  names: Array<string | undefined>;
  className?: string;
}) {
  const all = useIpStrikes();
  const [, tick] = useState(0);
  const row = ipStrikeFor(all, ...names);

  useEffect(() => {
    if (!row) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [row]);

  if (!row) return null;
  const remaining = strikeRemainingMs(row);
  if (remaining <= 0 && !row.accountBanned) return null;

  const ips = row.offendingIps.join(", ");
  return (
    <Badge
      variant="outline"
      title={
        `IP strike ${row.strikes}` +
        (ips ? ` · offending IP: ${ips}` : "") +
        (remaining > 0 ? ` · clears in ${fmtRemaining(remaining)}` : "") +
        (row.accountBanned ? " · account restricted" : " · account not restricted")
      }
      className={`mono gap-1 border-warning/40 bg-warning/10 text-warning text-[10px] px-1 py-0 whitespace-nowrap ${className}`}
    >
      <ShieldAlert className="h-2.5 w-2.5 shrink-0" />
      IP Strike
      {remaining > 0 && <span className="tabular-nums normal-case">{fmtRemaining(remaining)}</span>}
    </Badge>
  );
}
