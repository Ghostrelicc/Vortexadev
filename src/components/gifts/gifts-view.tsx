import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import {
  Plus,
  Trash2,
  Copy,
  Gift,
  Megaphone,
  Radio,
  Download,
  Send,
  Ticket,
  TicketPercent,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NumberField } from "@/components/ui/number-field";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { api, type GiftCode, type GiftRewardType } from "@/lib/api";
import { toast } from "@/lib/toast";
import { StatCard } from "@/components/patterns/stat-card";
import { GRID_4, PageBody, PageHeader, PageSection } from "@/components/patterns/page";

const REWARD_LABEL: Record<GiftRewardType, string> = {
  points: "Points",
  free_plan: "Free plan",
  plan_points: "Plan (via points)",
  plan_discount: "% off a plan (coupon)",
  plan_days: "Add days to plan",
  prepaid: "Prepaid top-up",
};

export function GiftsView({ mode }: { mode: "coupon" | "redeem" }) {
  const isRedeem = mode === "redeem";
  const { data } = useQuery({
    queryKey: ["gifts"],
    queryFn: () => api.gifts.list(),
    refetchInterval: 12_000,
    placeholderData: (prev) => prev,
  });
  const { data: plans = [] } = useQuery({
    queryKey: ["plans"],
    queryFn: () => api.plans.list(),
    placeholderData: (prev) => prev,
  });
  const { data: chats = [] } = useQuery({
    queryKey: ["bot-chats"],
    queryFn: () => api.gifts.chats(),
    refetchInterval: 60_000,
    placeholderData: (prev) => prev,
  });
  const [open, setOpen] = useState(false);
  const [bcastFor, setBcastFor] = useState<GiftCode | null>(null);
  const qc = useQueryClient();
  const remove = useMutation({
    onError: (e: Error) => toast.error(e?.message || "Action failed"),
    mutationFn: (code: string) => api.gifts.remove(code),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["gifts"] });
      toast.success("Deleted", { important: true });
    },
  });
  const toggle = useMutation({
    onError: (e: Error) => toast.error(e?.message || "Action failed"),
    mutationFn: (v: { code: string; active: boolean }) =>
      api.gifts.update(v.code, { active: v.active }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["gifts"] }),
  });
  const sendToChat = useMutation({
    mutationFn: (v: { code: string; chatId: string }) => api.gifts.sendToChat(v.code, v.chatId),
    onSuccess: (r) =>
      toast.success(`Sent · ${r.sent}/${r.totalChats}${r.failed ? ` · ${r.failed} failed` : ""}`, { important: true }),
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Send failed"),
  });

  const allCodes = data?.codes ?? [];
  const codes = allCodes.filter((c: any) => {
    const kind =
      c.kind || (c.rewardType === "points" && c.code.startsWith("GRVPN-") ? "redeem" : "coupon");
    return kind === mode;
  });
  const codeSet = new Set(codes.map((c: any) => c.code));
  const reds = (data?.redemptions ?? []).filter((r: any) => codeSet.has(r.code));
  const adminChats = data?.adminChatCount ?? 0;
  const adminChatList = chats.filter((c: any) => c.isAdmin);
  const planName = (id?: string) => (id && plans.find((p: any) => p.id === id)?.name) || "";

  const totals = useMemo(
    () => ({
      codes: codes.length,
      active: codes.filter((c: any) => c.active).length,
      redeemed: reds.length,
      pointsPaid: reds.reduce((s: number, r: any) => s + (r.points || 0), 0),
    }),
    [codes, reds],
  );

  const copy = (v: string) => {
    navigator.clipboard.writeText(v);
    toast.success("Copied", { important: true });
  };

  const exportCsv = () => {
    const rows: Array<Array<string | number>> = [
      [
        "type",
        "code",
        "reward_type",
        "plan",
        "points",
        "discount_percent",
        "duration_days",
        "duration_hours",
        "used",
        "max_uses",
        "active",
        "expires_at",
        "note",
        "telegram_id",
        "telegram_name",
        "redeemed_at",
      ],
    ];
    for (const c of codes) {
      rows.push([
        "code",
        c.code,
        c.rewardType,
        planName(c.planId),
        c.points || 0,
        c.discountPercent || 0,
        c.durationDays || 0,
        c.durationHours || 0,
        c.usedCount,
        c.maxUses,
        c.active ? "yes" : "no",
        c.expiresAt || "",
        c.note || "",
        "",
        "",
        "",
      ]);
    }
    for (const r of reds) {
      rows.push([
        "redemption",
        r.code,
        r.rewardType || "",
        planName(r.planId) || "",
        r.points ?? 0,
        0,
        0,
        0,
        "",
        "",
        "",
        "",
        "",
        r.telegramId,
        r.telegramName || "",
        r.at || "",
      ]);
    }
    const csv = rows
      .map((row) =>
        row
          .map((v) => {
            const s = String(v ?? "");
            return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
          })
          .join(","),
      )
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${mode === "redeem" ? "redeem-codes" : "coupons"}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${codes.length} codes · ${reds.length} redemptions`, { important: true });
  };

  return (
    <PageBody className="space-y-6">
      <PageHeader
        icon={isRedeem ? Ticket : TicketPercent}
        title={isRedeem ? "Redeem codes" : "Gift coupons"}
        description={
          <>
            {isRedeem ? (
              <>
                Grant <b>points</b> or a <b>free plan</b>. Post to selected groups / channels where
                the bot is admin. Each user can redeem a given code only once.
              </>
            ) : (
              <>
                Give <b>% off</b> a plan or a <b>free plan</b>. Broadcast to <b>all bot users</b> as
                a DM. Set max uses per code.
              </>
            )}
          </>
        }
        actions={
          <>
            {isRedeem && (
              <Badge variant="outline" className="gap-1">
                <Radio className="h-3 w-3" /> {adminChats} chats where bot is admin
              </Badge>
            )}
            <Button variant="outline" onClick={exportCsv}>
              <Download className="mr-1 h-4 w-4" /> Export CSV
            </Button>
            <Button onClick={() => setOpen(true)}>
              <Plus className="mr-1 h-4 w-4" /> New code
            </Button>
          </>
        }
      />

      <div className={GRID_4}>
        <StatCard icon={Ticket} label="Codes" value={totals.codes} tone="primary" />
        <StatCard icon={TicketPercent} label="Active" value={totals.active} tone="success" />
        <StatCard icon={Gift} label="Redemptions" value={totals.redeemed} tone="info" />
        <StatCard icon={Megaphone} label="Points paid" value={totals.pointsPaid} tone="warning" />
      </div>

      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Code</TableHead>
              <TableHead>Reward</TableHead>
              <TableHead>Uses</TableHead>
              <TableHead>Expires</TableHead>
              <TableHead>Note</TableHead>
              <TableHead>Active</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {codes.map((c: any) => {
              const exhausted = c.usedCount >= c.maxUses;
              const kind =
                c.kind ||
                (c.rewardType === "points" && c.code.startsWith("GRVPN-") ? "redeem" : "coupon");
              return (
                <TableRow key={c.code}>
                  <TableCell className="font-mono text-xs">
                    <div className="flex items-center gap-2">
                      {kind === "redeem" ? (
                        <Badge variant="secondary" className="gap-1">
                          <Ticket className="h-3 w-3" /> Redeem
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="gap-1">
                          <TicketPercent className="h-3 w-3" /> Coupon
                        </Badge>
                      )}
                      <span>{c.code}</span>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-6 w-6"
                        onClick={() => copy(c.code)}
                      >
                        <Copy className="h-3 w-3" />
                      </Button>
                    </div>
                  </TableCell>
                  <TableCell className="text-xs">
                    <RewardCell code={c} planName={planName(c.planId)} />
                  </TableCell>
                  <TableCell>
                    <Badge variant={exhausted ? "outline" : "secondary"}>
                      {c.usedCount} / {c.maxUses}
                    </Badge>
                    {c.cooldownDays ? (
                      <div className="text-xs text-muted-foreground mt-1">
                        cooldown {c.cooldownDays}d
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-xs">
                    {c.expiresAt ? new Date(c.expiresAt).toLocaleDateString() : "—"}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground max-w-[200px] truncate">
                    {c.note || ""}
                  </TableCell>
                  <TableCell>
                    <Switch
                      checked={c.active}
                      onCheckedChange={(v) => toggle.mutate({ code: c.code, active: v })}
                    />
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            title="Send to a specific group / channel"
                            disabled={adminChatList.length === 0}
                          >
                            <Send className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="max-h-72 overflow-auto">
                          <DropdownMenuLabel>Send code to…</DropdownMenuLabel>
                          <DropdownMenuSeparator />
                          {adminChatList.length === 0 && (
                            <DropdownMenuItem disabled>
                              No chats where bot is admin
                            </DropdownMenuItem>
                          )}
                          {adminChatList.map((ch) => (
                            <DropdownMenuItem
                              key={ch.chatId}
                              onClick={() => sendToChat.mutate({ code: c.code, chatId: ch.chatId })}
                            >
                              <span className="truncate">{ch.title || ch.chatId}</span>
                              <span className="ml-2 text-xs text-muted-foreground">{ch.type}</span>
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                      <Button
                        variant="ghost"
                        size="icon"
                        title="Broadcast (choose targets)"
                        onClick={() => setBcastFor(c)}
                      >
                        <Megaphone className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => confirm(`Delete ${c.code}?`) && remove.mutate(c.code)}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
            {codes.length === 0 && (
              <TableRow>
                <TableCell colSpan={7} className="py-10 text-center text-sm text-muted-foreground">
                  No promo codes yet.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Card>

      <PageSection title="Recent redemptions">
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Code</TableHead>
                <TableHead>Telegram user</TableHead>
                <TableHead>Reward</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {reds.slice(0, 100).map((r: any, i: number) => (
                <TableRow key={`${r.code}-${r.telegramId}-${i}`}>
                  <TableCell className="text-xs">{new Date(r.at).toLocaleString()}</TableCell>
                  <TableCell className="font-mono text-xs">{r.code}</TableCell>
                  <TableCell className="font-mono text-xs">
                    <a
                      className="hover:underline text-primary"
                      href={`tg://user?id=${r.telegramId}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {r.telegramName || r.telegramId}
                    </a>
                  </TableCell>
                  <TableCell className="text-xs">
                    {r.rewardType === "free_plan" ? (
                      <>Free {planName(r.planId) || "plan"}</>
                    ) : r.rewardType === "plan_points" ? (
                      <>
                        {r.points} pts · {planName(r.planId) || "plan"}
                      </>
                    ) : r.rewardType === "plan_discount" ? (
                      <>
                        🎟 {r.points} pts off · {planName(r.planId) || "plan"}
                      </>
                    ) : (
                      <>{r.points} points</>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {reds.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="py-6 text-center text-sm text-muted-foreground">
                    No redemptions yet.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </Card>
      </PageSection>

      <GiftDialog open={open} onOpenChange={setOpen} plans={plans} mode={mode} />
      <BroadcastDialog
        code={bcastFor}
        onClose={() => setBcastFor(null)}
        adminChatList={adminChatList}
        mode={mode}
      />
    </PageBody>
  );
}

function BroadcastDialog({
  code,
  onClose,
  adminChatList,
  mode,
}: {
  code: GiftCode | null;
  onClose: () => void;
  adminChatList: Array<{ chatId: string; title: string; type: string; isAdmin?: boolean }>;
  mode: "coupon" | "redeem";
}) {
  const isRedeem = mode === "redeem";
  // Coupons default to broadcasting to every bot user as a DM.
  // Redeem codes default to broadcasting to selected groups / channels where the bot is admin.
  const [toChats, setToChats] = useState(isRedeem);
  const [toUsers, setToUsers] = useState(!isRedeem);
  const [pickedChats, setPickedChats] = useState<Record<string, boolean>>({});
  const [userIds, setUserIds] = useState("");
  const send = useMutation({
    mutationFn: () => {
      if (!code) throw new Error("no code");
      const chatIds = Object.keys(pickedChats).filter((k) => pickedChats[k]);
      const users = userIds
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      return (api.gifts as any).broadcast(code.code, {
        toChats: chatIds.length === 0 && toChats,
        toUsers: users.length === 0 && toUsers,
        chatIds: chatIds.length ? chatIds : undefined,
        userIds: users.length ? users : undefined,
      });
    },
    onSuccess: (r: any) => {
      toast.success(`Sent to ${r.sent}/${r.totalChats}${r.failed ? ` · ${r.failed} failed` : ""}`, { important: true });
      onClose();
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Broadcast failed"),
  });
  return (
    <Dialog open={!!code} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isRedeem ? "Send" : "Broadcast"} {code?.code}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          {isRedeem ? (
            <div className="flex items-center justify-between rounded-md border p-2">
              <Label>All groups / channels where bot is admin</Label>
              <Switch checked={toChats} onCheckedChange={setToChats} />
            </div>
          ) : (
            <div className="flex items-center justify-between rounded-md border p-2">
              <div>
                <Label>All bot users (DM)</Label>
                <p className="text-xs text-muted-foreground">
                  Coupons are broadcast to every bot user's private chat.
                </p>
              </div>
              <Switch checked={toUsers} onCheckedChange={setToUsers} />
            </div>
          )}
          {adminChatList.length > 0 && (
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">
                {isRedeem
                  ? "Pick specific groups / channels (bot must be admin):"
                  : "…or also send to specific groups / channels:"}
              </Label>
              <div className="max-h-40 overflow-auto rounded-md border p-2 space-y-1">
                {adminChatList.map((ch) => (
                  <label key={ch.chatId} className="flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={!!pickedChats[ch.chatId]}
                      onChange={(e) =>
                        setPickedChats((p) => ({ ...p, [ch.chatId]: e.target.checked }))
                      }
                    />
                    <span className="truncate">{ch.title || ch.chatId}</span>
                    <span className="text-muted-foreground">({ch.type})</span>
                  </label>
                ))}
              </div>
            </div>
          )}
          {!isRedeem && (
            <div className="space-y-1">
              <Label className="text-xs">
                …or specific Telegram user IDs (comma or space separated)
              </Label>
              <Input
                placeholder="e.g. 123456789, 987654321"
                value={userIds}
                onChange={(e) => setUserIds(e.target.value)}
              />
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => send.mutate()} disabled={send.isPending}>
            Send
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RewardCell({ code, planName }: { code: GiftCode; planName: string }) {
  if (code.rewardType === "free_plan") {
    const dur: string[] = [];
    if (code.durationDays) dur.push(`${code.durationDays}d`);
    if (code.durationHours) dur.push(`${code.durationHours}h`);
    return (
      <>
        Free {planName || "plan"}
        {dur.length ? ` · ${dur.join(" ")}` : ""}
      </>
    );
  }
  if (code.rewardType === "plan_points") {
    return <>💠 Points for {planName || "plan"}</>;
  }
  if (code.rewardType === "plan_discount") {
    return (
      <>
        🎟 {code.discountPercent || 0}% off {planName || "plan"}
      </>
    );
  }
  return <>{code.points} points</>;
}

function GiftDialog({
  open,
  onOpenChange,
  plans,
  mode,
}: {
  open: boolean;
  onOpenChange: (b: boolean) => void;
  plans: Array<{ id: string; name: string; duration_days?: number }>;
  mode: "coupon" | "redeem";
}) {
  const kind = mode;
  const [rewardType, setRewardType] = useState<GiftRewardType>(
    mode === "redeem" ? "points" : "plan_discount",
  );
  const [code, setCode] = useState("");
  const [points, setPoints] = useState(100);
  const [maxUses, setMaxUses] = useState(1);
  const [expiresAt, setExpiresAt] = useState("");
  const [cooldownDays, setCooldownDays] = useState(0);
  const [note, setNote] = useState("");
  const [active, setActive] = useState(true);
  const [planId, setPlanId] = useState("");
  const [durationDays, setDurationDays] = useState(0);
  const [durationHours, setDurationHours] = useState(0);
  const [discountPercent, setDiscountPercent] = useState(20);
  const [doBroadcast, setDoBroadcast] = useState(false);
  const qc = useQueryClient();

  const reset = () => {
    setRewardType(mode === "redeem" ? "points" : "plan_discount");
    setCode("");
    setPoints(100);
    setMaxUses(1);
    setExpiresAt("");
    setCooldownDays(0);
    setNote("");
    setActive(true);
    setPlanId("");
    setDurationDays(0);
    setDurationHours(0);
    setDiscountPercent(20);
    setDoBroadcast(false);
  };

  const create = useMutation({
    mutationFn: () =>
      api.gifts.create({
        code: code.trim() || undefined,
        points: rewardType === "points" ? points : 0,
        maxUses,
        active,
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : undefined,
        note,
        rewardType,
        planId: rewardType !== "points" ? planId : undefined,
        durationDays: rewardType === "free_plan" ? durationDays : 0,
        durationHours: rewardType === "free_plan" ? durationHours : 0,
        discountPercent: rewardType === "plan_discount" ? discountPercent : 0,
        broadcast: doBroadcast,
        kind,
        cooldownDays,
      }),
    onSuccess: (g) => {
      qc.invalidateQueries({ queryKey: ["gifts"] });
      const b = g.broadcastResult;
      if (b && typeof b.sent === "number") {
        toast.success(`Created ${g.code} · broadcast ${b.sent}/${b.totalChats ?? 0}`, { important: true });
      } else {
        toast.success(`Created ${g.code}`, { important: true });
      }
      onOpenChange(false);
      reset();
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Failed"),
  });

  const canSubmit =
    (rewardType === "points" && points > 0) ||
    (rewardType === "free_plan" && !!planId) ||
    (rewardType === "plan_points" && !!planId) ||
    (rewardType === "plan_discount" && !!planId && discountPercent > 0 && discountPercent <= 100);

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) reset();
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>New {mode === "redeem" ? "redeem code" : "coupon"}</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2 space-y-1.5">
            <Label>Reward type</Label>
            <Select value={rewardType} onValueChange={(v) => setRewardType(v as GiftRewardType)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {mode === "redeem" ? (
                  <>
                    <SelectItem value="points">Points</SelectItem>
                    <SelectItem value="free_plan">Free plan</SelectItem>
                    <SelectItem value="plan_points">💠 Points for a specific plan</SelectItem>
                  </>
                ) : (
                  <>
                    <SelectItem value="plan_discount">🎟 % off a plan</SelectItem>
                    <SelectItem value="free_plan">Free plan</SelectItem>
                  </>
                )}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {REWARD_LABEL[rewardType]} —{" "}
              {rewardType === "free_plan"
                ? "we provision the plan for the user immediately after redeem."
                : rewardType === "plan_points"
                  ? "we grant enough points to buy the selected plan at the user's local price."
                  : rewardType === "plan_discount"
                    ? "we credit the coupon value in points (percent of the plan price) — user pays the rest."
                    : "we credit a flat number of points."}
            </p>
          </div>

          <div className="col-span-2 space-y-1.5">
            <Label>Code (optional)</Label>
            <Input
              placeholder="Auto-generates as GRVPN-XXXXXX"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
            />
            <p className="text-xs text-muted-foreground">3–40 chars, A–Z 0–9 _ -</p>
          </div>

          {rewardType === "points" && (
            <div className="space-y-1.5">
              <Label>Points</Label>
              <NumberField min="1" value={points} onChange={(e) => setPoints(+e.target.value)} />
            </div>
          )}

          {rewardType !== "points" && (
            <div className="col-span-2 space-y-1.5">
              <Label>Plan</Label>
              <Select value={planId} onValueChange={setPlanId}>
                <SelectTrigger>
                  <SelectValue placeholder="Select plan" />
                </SelectTrigger>
                <SelectContent>
                  {plans.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {rewardType === "free_plan" && (
            <>
              <div className="space-y-1.5">
                <Label>Extra days (0 = use plan default)</Label>
                <NumberField
                  min="0"
                  value={durationDays}
                  onChange={(e) => setDurationDays(+e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Extra hours</Label>
                <NumberField
                  min="0"
                  value={durationHours}
                  onChange={(e) => setDurationHours(+e.target.value)}
                />
              </div>
            </>
          )}

          {rewardType === "plan_discount" && (
            <div className="space-y-1.5">
              <Label>Discount %</Label>
              <NumberField
                min="1"
                max="100"
                value={discountPercent}
                onChange={(e) => setDiscountPercent(Math.max(1, Math.min(100, +e.target.value)))}
              />
            </div>
          )}

          <div className="space-y-1.5">
            <Label>Max uses {mode === "coupon" ? "(across all users)" : "(total)"}</Label>
            <NumberField min="1" value={maxUses} onChange={(e) => setMaxUses(+e.target.value)} />
            <p className="text-xs text-muted-foreground">
              {mode === "redeem"
                ? "Each user can redeem this code only once."
                : "How many total redemptions are allowed."}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label>Expires (optional)</Label>
            <Input type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>Cooldown (days)</Label>
            <NumberField
              min="0"
              value={cooldownDays}
              onChange={(e) => setCooldownDays(Math.max(0, +e.target.value))}
            />
            <p className="text-xs text-muted-foreground">0 = use global setting</p>
          </div>

          <div className="col-span-2 space-y-1.5">
            <Label>Note</Label>
            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Campaign / recipient"
            />
          </div>

          <div className="col-span-2 flex items-center justify-between rounded-md border p-3">
            <div>
              <Label>Active immediately</Label>
              <p className="text-xs text-muted-foreground">Redeemable right after creation</p>
            </div>
            <Switch checked={active} onCheckedChange={setActive} />
          </div>

          <div className="col-span-2 flex items-center justify-between rounded-md border p-3">
            <div>
              <Label className="flex items-center gap-2">
                <Megaphone className="h-4 w-4" />
                {mode === "redeem"
                  ? "Announce to groups & channels"
                  : "Broadcast to all bot users (DM)"}
              </Label>
              <p className="text-xs text-muted-foreground">
                {mode === "redeem"
                  ? "Sends the code to every group/channel where the bot is admin."
                  : "Sends the coupon to every bot user in a private chat."}
              </p>
            </div>
            <Switch checked={doBroadcast} onCheckedChange={setDoBroadcast} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => create.mutate()} disabled={!canSubmit || create.isPending}>
            Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
