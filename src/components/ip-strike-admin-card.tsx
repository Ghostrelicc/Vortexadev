// Settings → IP Strike: the admin's live view of every strike in the fleet.
//
// Everything here is scoped to ONE account and ONE offending IP, except the
// two explicit fleet-wide maintenance buttons. An admin can see the active
// strike, the offending addresses, the remaining cooldown, and lift any of it.

import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ShieldAlert, ShieldCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { SectionCard } from "@/components/patterns/section-card";
import { toast } from "@/lib/toast";
import { useIpStrikesQuery, ipStrikesQueryKey } from "@/lib/panel-queries";


function fmt(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function IpStrikeAdminCard() {
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();

  // One shared query key for the whole panel: this card and the multi-login
  // review desk collapse into a single in-flight request instead of two
  // independent timers hitting the same endpoint.
  const { data } = useIpStrikesQuery(10_000);
  const rows = data?.rows ?? [];

  const load = useCallback(
    () => qc.invalidateQueries({ queryKey: ipStrikesQueryKey }),
    [qc],
  );

  const act = useCallback(
    async (body: Record<string, unknown>, ok: string) => {
      setBusy(true);
      try {
        const res = await fetch("/api/panel/ip-strikes", {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = (await res.json()) as { ok?: boolean; error?: string };
        if (data?.ok) toast.success(ok, { important: true });
        else toast.error(data?.error ?? "Action failed");
        await load();
      } catch {
        toast.error("Action failed");
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  return (
    <SectionCard
      title={
        <span className="flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-warning" /> Active IP Strikes
        </span>
      }
      subtitle={
        <span className="text-caption font-normal normal-case tracking-normal text-muted-foreground">
          Every live strike, its offending addresses and the time left. Actions affect only the
          selected account and address.
        </span>
      }
    >
      {!rows.length && (
        <div className="flex items-center gap-2 rounded-md border border-border/60 bg-card/40 px-3 py-4 text-xs text-muted-foreground">
          <ShieldCheck className="h-4 w-4 text-success" /> No account currently has an IP strike.
        </div>
      )}

      <div className="space-y-2">
        {rows.map((row) => (
          <div key={row.user} className="rounded-md border border-border/60 bg-card/40 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-medium">
                <span className="mono">{row.user}</span>
                <span className="ml-2 text-xs text-muted-foreground">
                  strike {row.strikes}
                  {row.limit ? ` · limit ${row.limit}` : ""}
                  {(row.cooldownRemainingMs ?? 0) > 0 ? ` · cooldown ${fmt(row.cooldownRemainingMs ?? 0)}` : ""}
                  {row.accountBanned
                    ? ` · account restricted (${fmt(row.accountBanRemainingMs ?? 0)})`
                    : " · account not restricted"}
                </span>
              </div>
              <div className="flex gap-2">
                {row.accountBanned && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => act({ action: "clear-ban", user: row.user }, "Account restriction lifted")}
                  >
                    Lift account restriction
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => act({ action: "clear", user: row.user }, "Strike cleared")}
                >
                  Clear strike
                </Button>
              </div>
            </div>

            {(row.offendingIps ?? []).length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {(row.offendingIps ?? []).map((b) => (
                  <div
                    key={b.ip}
                    className="flex items-center gap-2 rounded border border-warning/40 bg-warning/10 px-2 py-1 text-caption"
                  >
                    <span className="mono">{b.ip}</span>
                    <span className="tabular-nums text-muted-foreground">{fmt(b.remainingMs)}</span>
                    <button
                      type="button"
                      disabled={busy}
                      className="text-primary hover:underline"
                      onClick={() => act({ action: "unban-ip", user: row.user, ip: b.ip }, `Unbanned ${b.ip}`)}
                    >
                      Unban
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="flex flex-wrap justify-end gap-2 pt-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => act({ action: "unban-all" }, "All IP bans removed")}
        >
          Remove all IP bans
        </Button>
        <Button
          size="sm"
          variant="destructive"
          disabled={busy}
          onClick={() => act({ action: "clear-all" }, "All strikes, cooldowns and warnings cleared")}
        >
          Clear all strikes & cooldowns
        </Button>
      </div>
    </SectionCard>
  );
}
