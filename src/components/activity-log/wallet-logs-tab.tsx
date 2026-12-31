import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownLeft, ArrowUpRight, Gift } from "lucide-react";
import { api, formatMoney, type WalletTx } from "@/lib/api";
import { cn } from "@/lib/utils";
import { FilterBar, LogList } from "./log-list";

const kindOf = (t: WalletTx) => /gift|coupon|redeem/.test(`${t.kind} ${t.reason}`.toLowerCase()) ? "gift" : t.delta >= 0 ? "topup" : "spent";

export function WalletLogsTab() {
  const q = useQuery({ queryKey: ["wallet", "logs"], queryFn: () => api.wallet.list() });
  const [f, setF] = useState("all");
  const [s, setS] = useState("");
  const all = useMemo(() => [...(q.data ?? [])].sort((a, b) => +new Date(b.ts) - +new Date(a.ts)), [q.data]);
  const rows = all.filter((t) => (f === "all" || kindOf(t) === f) &&
    (!s || `${t.telegram_id} ${t.reason} ${t.note}`.toLowerCase().includes(s.toLowerCase())));
  const count = (k: string) => all.filter((t) => kindOf(t) === k).length;
  return (
    <div className="space-y-3">
      <FilterBar value={f} onChange={setF} search={s} onSearch={setS} placeholder="Search Telegram ID or reason" viewsScope="logs-wallet"
        filters={[{ key: "all", label: "All", count: all.length }, { key: "topup", label: "Top-ups", count: count("topup") },
          { key: "spent", label: "Spent", count: count("spent") }, { key: "gift", label: "Gifts", count: count("gift") }]} />
      <LogList loading={q.isLoading} error={q.isError} empty="No wallet activity yet."
        rows={rows.map((t) => {
          const k = kindOf(t);
          const Icon = k === "gift" ? Gift : k === "topup" ? ArrowDownLeft : ArrowUpRight;
          return {
            id: String(t.id), ts: t.ts,
            icon: <Icon className={cn("h-4 w-4", k === "spent" ? "text-destructive" : k === "gift" ? "text-primary" : "text-success")} />,
            title: t.reason || t.note || t.kind,
            meta: [`TG ${t.telegram_id}`, t.track, t.admin_actor && `by ${t.admin_actor}`].filter(Boolean).join(" · "),
            right: (
              <div className="text-right">
                <div className={cn("mono text-xs font-semibold leading-5", t.delta >= 0 ? "text-success" : "text-destructive")}>
                  {t.delta >= 0 ? "+" : "−"}{formatMoney(Math.abs(t.delta))}
                </div>
                <div className="mono text-micro leading-4 text-muted-foreground">bal {formatMoney(t.balance_after)}</div>
              </div>
            ),
          };
        })} />
    </div>
  );
}
