// Admin review desk for multi-login enforcement.
//
// Shows every account currently carrying strikes for exceeding its combined
// device limit, plus the appeals suspended users filed. The admin can reactivate
// (clears the strike history), delete the account, or just reply.

import { useState, useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ShieldAlert, RotateCcw, Trash2, Send } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { sendAdminTelegram } from "@/lib/node-events.functions";
import { toast } from "@/lib/toast";
import { useIpStrikesQuery, ipStrikesQueryKey } from "@/lib/panel-queries";

type StrikeRow = {
  user: string;
  strikes: number;
  lastAt: number;
  cooldownUntil: number;
  suspended: boolean;
  lastIps: string[];
  telegramId?: string;
  limit?: number;
};

type Appeal = {
  id: string;
  user: string;
  telegramId?: string;
  at: number;
  message?: string;
  status: "open" | "resolved";
  adminReply?: string;
  decision?: "reactivated" | "deleted" | "rejected";
};

async function post(body: Record<string, unknown>) {
  const res = await fetch("/api/panel/ip-strikes", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`request failed (${res.status})`);
  return res.json();
}

export function MultiLoginEnforcementCard() {
  const [reply, setReply] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const qc = useQueryClient();

  // Shares the ["panel","ip-strikes"] key with IpStrikeAdminCard, so mounting
  // both costs one request, not two.
  const { data } = useIpStrikesQuery(20_000);
  const rows = (data?.rows ?? []) as StrikeRow[];
  const appeals = (data?.appeals ?? []) as Appeal[];

  const load = useCallback(() => qc.invalidateQueries({ queryKey: ipStrikesQueryKey }), [qc]);

  const notify = async (row: StrikeRow, text: string) => {
    if (!row.telegramId) return;
    try {
      await sendAdminTelegram({ data: { chatId: row.telegramId, text } });
    } catch {
      /* bot off — the panel action still applied */
    }
  };

  const act = async (row: StrikeRow, decision: "reactivated" | "deleted" | "rejected") => {
    setBusy(row.user + decision);
    try {
      const accounts = await api.accounts.list();
      const acct = accounts.find((a) => a.username === row.user);
      if (decision === "reactivated" && acct)
        await api.accounts.update(acct.id, { status: "active" });
      if (decision === "deleted" && acct) await api.accounts.remove(acct.id);
      await post({ action: "decide", user: row.user, decision, reply: reply[row.user] });
      const note = reply[row.user] ? `\n\nAdmin: ${reply[row.user]}` : "";
      await notify(
        row,
        decision === "reactivated"
          ? `✅ <b>Account reactivated</b>\n<code>${row.user}</code> is active again. Keep within your ${row.limit ?? "device"} device limit.${note}`
          : decision === "deleted"
            ? `🗑 <b>Account deleted</b>\n<code>${row.user}</code> was removed after repeated multi-login.${note}`
            : `❌ <b>Appeal rejected</b>\n<code>${row.user}</code> stays suspended.${note}`,
      );
      toast.success(
        decision === "reactivated"
          ? "Account reactivated"
          : decision === "deleted"
            ? "Account deleted"
            : "Appeal rejected",
        { important: true },
      );
      setReply((r) => ({ ...r, [row.user]: "" }));
      await load();
    } catch (e) {
      toast.error((e as Error).message || "Action failed");
    } finally {
      setBusy("");
    }
  };

  const forgive = async (row: StrikeRow) => {
    setBusy(row.user + "clear");
    try {
      await post({ action: "clear", user: row.user });
      toast.success("Strike history cleared", { important: true });
      await load();
    } catch (e) {
      toast.error((e as Error).message || "Action failed");
    } finally {
      setBusy("");
    }
  };

  if (!rows.length) return null;

  const appealOf = (user: string) => appeals.find((a) => a.user === user && a.status === "open");

  return (
    <Card className="border-border/60 bg-card/70 p-5 backdrop-blur">
      <div className="mb-3 flex items-center gap-2">
        <ShieldAlert className="h-4 w-4 text-warning" />
        <div className="font-display text-sm font-semibold">Multi-login enforcement</div>
        <Badge variant="outline" className="mono">
          {rows.length}
        </Badge>
      </div>
      <p className="mb-4 text-xs text-muted-foreground">
        Combined device count across every assigned node. Strike 1 → warn + 1 h cooldown, strike 2 →
        warn + 3 h cooldown, strike 3 → suspension with appeal. Accounts without a Telegram owner
        are only disconnected.
      </p>

      <div className="grid gap-3">
        {rows.map((row) => {
          const appeal = appealOf(row.user);
          const cooling = row.cooldownUntil > Date.now();
          return (
            <div key={row.user} className="rounded-lg border border-border/60 bg-background/40 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="mono text-sm font-semibold">{row.user}</span>
                <Badge
                  variant="outline"
                  className={
                    row.suspended
                      ? "border-destructive/40 text-destructive"
                      : "border-warning/40 text-warning"
                  }
                >
                  {row.suspended ? "suspended" : `strike ${row.strikes}/3`}
                </Badge>
                {row.limit ? (
                  <Badge variant="outline" className="mono">
                    limit {row.limit}
                  </Badge>
                ) : null}
                <span className="mono text-xs text-muted-foreground">
                  {row.lastIps.length} device(s) · last {new Date(row.lastAt).toLocaleString()}
                </span>
                {cooling ? (
                  <span className="mono text-xs text-muted-foreground">
                    cooldown until {new Date(row.cooldownUntil).toLocaleTimeString()}
                  </span>
                ) : null}
                {!row.telegramId ? (
                  <Badge variant="outline" className="text-muted-foreground">
                    no telegram · kill only
                  </Badge>
                ) : null}
              </div>

              {row.lastIps.length ? (
                <div className="mt-2 flex flex-wrap gap-1">
                  {row.lastIps.map((ip) => (
                    <Badge key={ip} variant="outline" className="mono text-caption">
                      {ip}
                    </Badge>
                  ))}
                </div>
              ) : null}

              {appeal ? (
                <div className="mt-2 rounded-md border border-primary/30 bg-primary/5 p-2 text-xs">
                  <span className="font-semibold">
                    Appeal · {new Date(appeal.at).toLocaleString()}
                  </span>
                  {appeal.message ? (
                    <p className="mt-1 text-muted-foreground">{appeal.message}</p>
                  ) : null}
                </div>
              ) : null}

              {row.suspended ? (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Input
                    value={reply[row.user] ?? ""}
                    onChange={(e) => setReply((r) => ({ ...r, [row.user]: e.target.value }))}
                    placeholder="Reply to the user (optional)"
                    className="h-8 max-w-xs text-xs"
                  />
                  <Button size="sm" disabled={!!busy} onClick={() => void act(row, "reactivated")}>
                    <RotateCcw className="mr-1 h-3.5 w-3.5" /> Reactivate
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={!!busy}
                    onClick={() => void act(row, "deleted")}
                  >
                    <Trash2 className="mr-1 h-3.5 w-3.5" /> Delete
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!!busy}
                    onClick={() => void act(row, "rejected")}
                  >
                    <Send className="mr-1 h-3.5 w-3.5" /> Reject appeal
                  </Button>
                </div>
              ) : (
                <div className="mt-3">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!!busy}
                    onClick={() => void forgive(row)}
                  >
                    Clear strikes
                  </Button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
}
