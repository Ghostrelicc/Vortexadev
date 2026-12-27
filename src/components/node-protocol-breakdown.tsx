import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import {
  accountNodeBytes,
  protoGroupOf,
  type NodeUserTotals,
  type ProtoGroup,
  type ProtoUsage,
} from "@/lib/node-user-usage-store";

/** Every reported protocol a panel account can run, in display order. */
const PROTOCOLS: { key: string; label: string; group: ProtoGroup }[] = [
  { key: "vless", label: "VLESS", group: "xray" },
  { key: "vmess", label: "VMess", group: "xray" },
  { key: "trojan", label: "Trojan", group: "xray" },
  { key: "ssh", label: "SSH", group: "ssh" },
];

function fmt(n: number) {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let v = Math.max(0, n), i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 2)} ${u[i]}`;
}

type Acct = { id?: string; username?: string; loginUsername?: string; protocol?: string };

/** Exact per-protocol bytes for one node.
 *
 * The coarse card splits a node into Xray / SSH / ZIVPN. Operators also need to
 * know which Xray protocol moved those bytes, so this breaks each root plane
 * down by the accounts' own protocol. Every plane is normalised to the
 * authoritative plane total (`usage`), so the sum here always equals the node's
 * VPN traffic figure shown everywhere else — no plane can read high or low. */
export function nodeProtocolBytes(
  totals: NodeUserTotals,
  accounts: Acct[] | null | undefined,
  nodeId: string,
  usage: ProtoUsage,
): { key: string; label: string; bytes: number }[] {
  const raw = new Map<string, number>(PROTOCOLS.map((p) => [p.key, 0]));
  for (const a of accounts ?? []) {
    const key = String(a.protocol ?? "vless");
    if (!raw.has(key)) continue;
    raw.set(
      key,
      (raw.get(key) ?? 0) +
        accountNodeBytes(totals, nodeId, a.protocol, String(a.username ?? ""), a.loginUsername, a.id),
    );
  }
  // Normalise per root plane so the breakdown adds up to the measured plane.
  return PROTOCOLS.map((p) => {
    const planeTotal = Math.max(0, Number(usage[p.group] ?? 0));
    const members = PROTOCOLS.filter((x) => x.group === p.group);
    const measured = members.reduce((s, x) => s + (raw.get(x.key) ?? 0), 0);
    const mine = raw.get(p.key) ?? 0;
    const bytes =
      measured > 0
        ? (mine / measured) * planeTotal
        : members.length === 1
          ? planeTotal
          : 0;
    return { key: p.key, label: p.label, bytes };
  });
}

/** Per-protocol usage table for one node (VLESS · VMess · Trojan · SSH). */
export function NodeProtocolBreakdown({
  totals,
  accounts,
  nodeId,
  usage,
  title = "Usage by protocol",
}: {
  totals: NodeUserTotals;
  accounts: Acct[] | null | undefined;
  nodeId: string;
  usage: ProtoUsage;
  title?: string;
}) {
  const rows = nodeProtocolBytes(totals, accounts, nodeId, usage);
  const total = rows.reduce((s, r) => s + r.bytes, 0);
  return (
    <Card className="p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-display text-sm font-semibold tracking-tight text-foreground">{title}</h3>
          <p className="mt-0.5 text-micro font-medium text-muted-foreground">
            Measured bytes per account protocol on this node
          </p>
        </div>
        <div className="mono text-sm font-semibold tabular-nums text-primary">{fmt(total)}</div>
      </div>
      <div className="space-y-2">
        {rows.map((r) => {
          const share = total > 0 ? (r.bytes / total) * 100 : 0;
          return (
            <div key={r.key} className="flex items-center gap-3">
              <div className="mono w-24 shrink-0 text-caption text-muted-foreground">
                {r.label}
              </div>
              <Progress value={share} className="h-1.5 flex-1" />
              <div className="mono w-24 shrink-0 text-right text-xs font-semibold tabular-nums">
                {fmt(r.bytes)}
              </div>
              <div className="mono w-14 shrink-0 text-right text-caption tabular-nums text-muted-foreground">
                {share.toFixed(1)}%
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

void protoGroupOf;
