import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState, useRef, Suspense } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NumberField } from "@/components/ui/number-field";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { api, type BotSettings } from "@/lib/api";
import { toast } from "@/lib/toast";
import {
  Bot, LifeBuoy, MessageSquare, Send, Sparkles, Upload, Loader2, X,
  Save, RotateCcw, AlertTriangle, CheckCircle2, Circle, ExternalLink,
  ShieldCheck, Server, Power, Activity, BellRing, Copy,
} from "lucide-react";
import { BotSkeleton } from "@/components/skeletons";
import { PageBody, PageHeader } from "@/components/patterns/page";
import { CardHeaderRow } from "@/components/patterns/card-header";


export const Route = createFileRoute("/_authed/bot")({
  head: () => ({ meta: [
{ title: "Telegram Bot — ReignovaX VPN" },
{ name: "description", content: "Manage ReignovaX VPN Telegram bots." },
{ property: "og:title", content: "Telegram Bot — ReignovaX VPN" },
{ property: "og:description", content: "Manage ReignovaX VPN Telegram bots." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
] }),
  component: BotPage,
});

function BotPage() {
  const { data } = useQuery({ 
    queryKey: ["bot"], 
    queryFn: () => api.bot.get(), 
    placeholderData: (prev) => prev,
    staleTime: 30_000, // Trust the background pre-warmer
  });
  const [f, setF] = useState<Partial<BotSettings>>({});
  const [dirty, setDirty] = useState(false);
  useEffect(() => { if (data) { setF(data); setDirty(false); } }, [data]);
  const qc = useQueryClient();

  const patch = (p: Partial<BotSettings>) => { setF((prev) => ({ ...prev, ...p })); setDirty(true); };

  const save = useMutation({
    mutationFn: () => api.bot.save(f),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bot"] });
      setDirty(false);
      toast.success("Bot settings saved", { important: true });
    },
    onError: (e: any) => toast.error(e?.message || "Could not save bot settings"),
  });
  const restart = useMutation({
    mutationFn: () => api.bot.restart(),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bot"] });
      toast.success("Bot & panel restarting — reconnecting in a few seconds", { important: true });
    },
    onError: (e: any) => toast.error(e?.message || "Could not restart bot"),
  });

  const lastError = (data as any)?.lastError as string | undefined;
  const username = (data as any)?.username as string | undefined;
  const supportUsername = (f.supportBotUsername || "").trim();
  const running = !!data?.running && !!data?.enabled;

  if (!data) return <BotSkeleton />;
  return (
    <PageBody>
      <div>
        <PageHeader
          icon={Bot}
          eyebrow={username ? `@${username}` : "Telegram"}
          title="Telegram bots"
          description={
            <span className="flex items-center gap-1.5">
              <StatusDot ok={running} />
              {!data?.enabled ? "main bot disabled" : running ? "main bot running" : "main bot stopped"}
              {supportUsername ? <> · <LifeBuoy className="h-3 w-3" /> @{supportUsername}</> : null}
            </span>
          }
          actions={
            <>
              <Badge variant={running ? "success" : "outline"}>{running ? "Running" : data.enabled ? "Stopped" : "Disabled"}</Badge>
              {dirty ? <Badge variant="outline" className="border-warning/40 text-warning">Unsaved</Badge> : null}
              <Button variant="outline" size="sm" onClick={() => restart.mutate()} disabled={restart.isPending}>
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                {restart.isPending ? "Restarting…" : "Restart"}
              </Button>
              <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending || !dirty}>
                <Save className="mr-1.5 h-3.5 w-3.5" />
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            </>
          }
        />
        {lastError ? (
          <div className="mt-2 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
            <AlertTriangle className="mt-[2px] h-3.5 w-3.5 shrink-0" />
            <span>{lastError}</span>
          </div>
        ) : null}
      </div>

      <Tabs defaultValue="main" className="space-y-4">
        <TabsList className="w-full flex-nowrap justify-start overflow-x-auto [&>button]:shrink-0">
          <TabsTrigger value="main"><Bot className="mr-1.5 h-3.5 w-3.5" />Main bot</TabsTrigger>
          <TabsTrigger value="support"><LifeBuoy className="mr-1.5 h-3.5 w-3.5" />Support bot</TabsTrigger>
          <TabsTrigger value="features"><Power className="mr-1.5 h-3.5 w-3.5" />Features</TabsTrigger>
          <TabsTrigger value="admin"><ShieldCheck className="mr-1.5 h-3.5 w-3.5" />Admin controls</TabsTrigger>
          <TabsTrigger value="content"><Sparkles className="mr-1.5 h-3.5 w-3.5" />Content</TabsTrigger>
          <TabsTrigger value="broadcast"><MessageSquare className="mr-1.5 h-3.5 w-3.5" />Broadcast</TabsTrigger>
          
          <TabsTrigger value="dm"><Send className="mr-1.5 h-3.5 w-3.5" />Direct message</TabsTrigger>

        </TabsList>

        {/* MAIN BOT ------------------------------------------------------ */}
        <TabsContent value="main" className="space-y-4">
          <SectionCard
            icon={<Bot className="h-4 w-4 text-primary" />}
            title="Connection"
            subtitle="Users buy plans, upload payment proof, and receive configs through this bot."
            action={
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">Enabled</span>
                <Switch checked={f.enabled ?? false} onCheckedChange={(v) => patch({ enabled: v })} />
              </div>
            }
          >
            <Field label="Bot token" hint="Get one from @BotFather.">
              <Input type="password" autoComplete="off" placeholder="123456:ABC…" value={f.token ?? ""} onChange={(e) => patch({ token: e.target.value })} />
            </Field>
            <Field label="Admin chat ID" hint={<>Receives new-payment notifications. The first user who runs <code>/admin</code> when this is empty is auto-registered.</>}>
              <Input placeholder="e.g. 123456789" value={f.adminChatId ?? ""} onChange={(e) => patch({ adminChatId: e.target.value })} />
            </Field>
            <Field label="Log chat ID (optional)" hint="Server activity is forwarded here. Add the bot as admin of your channel/group and paste its numeric chat ID.">
              <Input placeholder="e.g. -1001234567890" value={f.logChatId ?? ""} onChange={(e) => patch({ logChatId: e.target.value })} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Force-join channel" hint="Shown in the welcome message.">
                <Input placeholder="@grvpn_news" value={f.forceChannel ?? ""} onChange={(e) => patch({ forceChannel: e.target.value })} />
              </Field>
              <Field label="Community group" hint="Optional public discussion.">
                <Input placeholder="@grvpn_chat" value={f.forceGroup ?? ""} onChange={(e) => patch({ forceGroup: e.target.value })} />
              </Field>
            </div>
          </SectionCard>
        </TabsContent>

        {/* SUPPORT BOT --------------------------------------------------- */}
        <TabsContent value="support" className="space-y-4">
          <SectionCard
            icon={<LifeBuoy className="h-4 w-4 text-primary" />}
            title="Support bot (optional)"
            subtitle="Route 1-on-1 support conversations through a dedicated bot so the main bot's menu stays clean. Leave empty to keep everything on the main bot."
            action={supportUsername ? (
              <a href={`https://t.me/${supportUsername}`} target="_blank" rel="noreferrer"
                 className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
                @{supportUsername} <ExternalLink className="h-3 w-3" />
              </a>
            ) : null}
          >
            <Field label="Support bot token" hint="A separate BotFather token dedicated to support. Leave the field empty and Save to disable the support bot.">
              <Input
                placeholder={f.supportBotTokenIsSecret ? "*** (saved — paste a new token to replace)" : "123456:ABC…"}
                value={f.supportBotToken === "***" ? "" : (f.supportBotToken ?? "")}
                onChange={(e) => patch({ supportBotToken: e.target.value })}
              />
            </Field>
            <Field label="Support bot username" hint="Auto-detected on save. Override to display a custom handle in welcome messages.">
              <Input placeholder="grvpn_support_bot"
                     value={f.supportBotUsername ?? ""}
                     onChange={(e) => patch({ supportBotUsername: e.target.value })} />
            </Field>
          </SectionCard>

          <SupportModeCard f={f} patch={patch} />
        </TabsContent>


        {/* FEATURES ------------------------------------------------------ */}
        <TabsContent value="features" className="space-y-4">
          <BotFeaturesCard f={f} patch={patch} />
        </TabsContent>

        {/* ADMIN CONTROLS ------------------------------------------------ */}
        <TabsContent value="admin" className="space-y-4">
          <AdminControlsCard f={f} patch={patch} />
        </TabsContent>


        {/* CONTENT ------------------------------------------------------- */}
        <TabsContent value="content" className="space-y-4">
          <SectionCard
            icon={<Sparkles className="h-4 w-4 text-primary" />}
            title="Welcome & content"
            subtitle="What your users see the first time they open the bot and when they buy a plan."
          >
            <Field label="Welcome message" hint={<>Placeholders: <code>{"{name}"}</code>, <code>{"{username}"}</code>, <code>{"{brand}"}</code>. Leave blank for the default greeting.</>}>
              <Textarea rows={3} value={f.welcomeText ?? ""} onChange={(e) => patch({ welcomeText: e.target.value })} />
            </Field>
            <Field label="Welcome image / GIF URL" hint="Sent above the welcome text on /start. Leave blank for text-only.">
              <Input placeholder="https://…/banner.png or .gif/.mp4" value={f.welcomeMedia ?? ""} onChange={(e) => patch({ welcomeMedia: e.target.value })} />
            </Field>
            <Field label="Payment instructions" hint="Shown when a user picks a plan (QRIS, bank, crypto address, etc.).">
              <Textarea rows={5} value={f.paymentInstructions ?? ""} onChange={(e) => patch({ paymentInstructions: e.target.value })} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Payment QR image URL">
                <Input value={f.paymentQrUrl ?? ""} onChange={(e) => patch({ paymentQrUrl: e.target.value })} />
              </Field>
              <Field label="Auto-delete sensitive messages (minutes)" hint="Configs, payment details, and receipts are removed from Telegram after this many minutes.">
                <NumberField value={f.autoDeleteMinutes ?? 10} onChange={(e) => patch({ autoDeleteMinutes: +e.target.value })} />
              </Field>
            </div>
          </SectionCard>
        </TabsContent>

        {/* BROADCAST ----------------------------------------------------- */}
        <TabsContent value="broadcast" className="space-y-4">
          <BroadcastCard />
        </TabsContent>


        {/* DM ------------------------------------------------------------ */}
        <TabsContent value="dm" className="space-y-4">
          <DirectMessageCard />
        </TabsContent>
      </Tabs>
    </PageBody>
  );
}


/* ---------- shared primitives ---------- */

function StatusDot({ ok }: { ok: boolean }) {
  return ok ? <CheckCircle2 className="h-3 w-3 text-success" /> : <Circle className="h-3 w-3 text-muted-foreground/50" />;
}

function SectionCard({ icon, title, subtitle, action, children }: {
  icon?: React.ReactNode; title: string; subtitle?: string; action?: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <section className="min-w-0 border-t border-border">
      <CardHeaderRow title={<span className="flex items-center gap-2">{icon}{title}</span>} meta={action} />
      <div className="space-y-4 p-5">{children}</div>
    </section>
  );
}

/** Reply behaviour: bot answers users, or acts as a human-only support inbox. */
function SupportModeCard({
  f, patch,
}: { f: Partial<BotSettings>; patch: (p: Partial<BotSettings>) => void }) {
  const sm = f.supportMode ?? {};
  const setSm = (p: Partial<NonNullable<BotSettings["supportMode"]>>) =>
    patch({ supportMode: { ...sm, ...p } });
  const mode = sm.replyMode ?? (sm.autoReply === false ? "human" : "bot");
  const hasSupportBot = Boolean((f.supportBotUsername || "").trim() || (f.supportBotToken || "").trim() || f.supportBotTokenIsSecret);

  const MODES: Array<{ key: "none" | "human" | "bot"; title: string; hint: string }> = [
    { key: "none",  title: "No reply",    hint: "The bot stays completely silent. Tickets only appear in the admin chat and the web panel." },
    { key: "human", title: "Human reply", hint: "Messages are silently forwarded to admins and the web panel. Your answers look like a real person wrote them." },
    { key: "bot",   title: "Bot reply",   hint: "The bot confirms receipt with an estimated reply time, then delivers the admin's answer when it arrives." },
  ];

  return (
    <SectionCard
      icon={<MessageSquare className="h-4 w-4 text-primary" />}
      title="Reply mode"
      subtitle="Choose how the bot answers users who write into support."
      action={
        <span className="text-xs text-muted-foreground">
          {MODES.find((m) => m.key === mode)?.title}
        </span>
      }
    >
      <div className="grid gap-2 sm:grid-cols-3">
        {MODES.map((m) => {
          const active = mode === m.key;
          return (
            <button
              key={m.key}
              type="button"
              onClick={() => setSm({ replyMode: m.key, autoReply: m.key === "bot" })}
              className={`rounded-md border p-3 text-left text-xs transition-colors ${
                active
                  ? "border-primary/60 bg-transparent ring-1 ring-primary/40 text-foreground"
                  : "border-border/60 bg-muted/20 text-muted-foreground hover:border-border"
              }`}
            >
              <p className="mb-1 text-sm font-medium text-foreground">{m.title}</p>
              {m.hint}
            </button>
          );
        })}
      </div>

      {mode === "human" && (
        <Field
          label="Optional first-message line"
          hint="Sent once per conversation. Leave empty to stay completely silent."
        >
          <Textarea
            rows={2}
            placeholder="Hey! Give me a moment, I'm checking this for you."
            value={sm.manualReplyText ?? ""}
            onChange={(e) => setSm({ manualReplyText: e.target.value })}
          />
        </Field>
      )}

      {mode === "bot" && (
        <>
          <Field label="Automated acknowledgement" hint="Leave empty to use the default confirmation with the ETA below.">
            <Textarea
              rows={2}
              placeholder="Message received — our team usually replies within a few minutes."
              value={sm.botAckText ?? ""}
              onChange={(e) => setSm({ botAckText: e.target.value })}
            />
          </Field>
          <Field label="Estimated reply time (minutes)">
            <Input
              type="number"
              min={1}
              value={sm.expectedReplyMinutes ?? 15}
              onChange={(e) => setSm({ expectedReplyMinutes: Math.max(1, Number(e.target.value) || 1) })}
            />
          </Field>
        </>
      )}

      <label className="flex items-start justify-between gap-3 rounded-md border border-border/60 bg-muted/20 p-3">
        <div>
          <p className="text-sm font-medium">Forward user messages to admin</p>
          <p className="text-xs text-muted-foreground">Every incoming message is relayed to the admin chat and the web panel so you can answer manually.</p>
        </div>
        <Switch checked={sm.forwardToAdmin ?? true} onCheckedChange={(v) => setSm({ forwardToAdmin: v })} />
      </label>

      <label className="flex items-start justify-between gap-3 rounded-md border border-border/60 bg-muted/20 p-3">
        <div>
          <p className="text-sm font-medium">Support bot handles support only</p>
          <p className="text-xs text-muted-foreground">
            {hasSupportBot
              ? "Buying accounts and usage stay on the main bot; this bot is purely a support inbox."
              : "Add a support bot token above to use this."}
          </p>
        </div>
        <Switch
          checked={sm.supportOnly ?? true}
          disabled={!hasSupportBot}
          onCheckedChange={(v) => setSm({ supportOnly: v })}
        />
      </label>
    </SectionCard>
  );
}



function Field({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs font-medium">{label}</Label>
      {children}
      {hint ? <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">Details</summary><div className="mt-2 leading-relaxed">{hint}</div></details> : null}
    </div>
  );
}

/* ---------- feature switches ----------
 * Per-screen toggles (Dashboard / Profile / Wallet / …) and per-method
 * purchase toggles were removed on request: the bot menu is all-or-nothing
 * now. Only two switches remain — the master bot reply, and purchasing as a
 * whole. */

function BotFeaturesCard({
  f, patch,
}: {
  f: Partial<BotSettings>;
  patch: (p: Partial<BotSettings>) => void;
}) {
  const ft = f.features ?? {};
  const setFt = (p: Partial<NonNullable<BotSettings["features"]>>) =>
    patch({ features: { ...ft, ...p } });
  const repliesOn = ft.botReplies ?? true;
  const buyOn = ft.buy ?? true;

  return (
    <SectionCard
      icon={<Power className="h-4 w-4 text-primary" />}
      title="Bot features"
      subtitle="Two switches: whether the bot answers at all, and whether users can purchase."
    >
      <div className="rounded-lg border border-border/60 bg-muted/20 p-3">
        <ToggleRow
          icon={<Power className="h-3.5 w-3.5" />}
          label="Main bot reply"
          hint="Master switch. When off, users get no menu — only support (the main bot answers support itself if no support bot is set)."
          checked={repliesOn}
          onChange={(v) => setFt({ botReplies: v })}
        />
      </div>
      {!repliesOn ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
          Main bot reply is off — users see no panel, just the support entry. Admins can still use the bot.
        </div>
      ) : null}

      <div className="rounded-lg border border-border/60 bg-muted/20 p-3">
        <ToggleRow
          icon={<Sparkles className="h-3.5 w-3.5" />}
          label="Purchasing"
          hint="🛒 Buying accounts as a whole — plans, checkout and every payment method."
          checked={buyOn}
          onChange={(v) => setFt({ buy: v })}
        />
      </div>
      {!buyOn ? (
        <div className="rounded-md border border-warning/40 bg-warning/10 p-2 text-xs text-warning">
          Purchasing is completely off — the buy flow is hidden for users.
        </div>
      ) : null}
    </SectionCard>
  );
}


/* ---------- admin controls ---------- */

function AdminControlsCard({
  f, patch,
}: {
  f: Partial<BotSettings>;
  patch: (p: Partial<BotSettings>) => void;
}) {
  const ac = f.adminControls ?? {};
  const setAc = (p: Partial<NonNullable<BotSettings["adminControls"]>>) =>
    patch({ adminControls: { ...ac, ...p } });
  const extras = (f.extraAdminChatIds ?? []).join(", ");
  const commands: Array<{ cmd: string; desc: string; gated?: keyof NonNullable<BotSettings["adminControls"]> }> = [
    { cmd: "/nodes", desc: "List every node with status, live users and today's ↓/↑ throughput.", gated: "allowUsage" },
    { cmd: "/node_usage <id>", desc: "Detailed CPU / RAM / disk / traffic breakdown for a single node.", gated: "allowUsage" },
    { cmd: "/restart_node <id>", desc: "Restart Xray + agent on the selected node.", gated: "allowRestart" },
    { cmd: "/restart_all", desc: "Rolling restart across every online node.", gated: "allowRestart" },
    { cmd: "/stop_node <id>", desc: "Stop the node process (kept in inventory).", gated: "allowStopDisable" },
    { cmd: "/disable_node <id>", desc: "Mark node disabled — users are re-routed away.", gated: "allowStopDisable" },
    { cmd: "/enable_node <id>", desc: "Bring a stopped or disabled node back online.", gated: "allowStopDisable" },
    { cmd: "/accounts_today", desc: "Report accounts created in the last 24h with plan & payer." },
    { cmd: "/help_admin", desc: "Show this menu inside Telegram." },
  ];

  return (
    <SectionCard
      icon={<ShieldCheck className="h-4 w-4 text-primary" />}
      title="Admin controls on Telegram"
      subtitle="Give admins node visibility and safe kill-switches straight from the bot chat."
      action={
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">Enabled</span>
          <Switch checked={ac.enabled ?? true} onCheckedChange={(v) => setAc({ enabled: v })} />
        </div>
      }
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <ToggleRow
          icon={<Activity className="h-3.5 w-3.5" />}
          label="Node usage & listing"
          hint="Enables /nodes and /node_usage."
          checked={ac.allowUsage ?? true}
          onChange={(v) => setAc({ allowUsage: v })}
        />
        <ToggleRow
          icon={<RotateCcw className="h-3.5 w-3.5" />}
          label="Restart from Telegram"
          hint="Enables /restart_node and /restart_all."
          checked={ac.allowRestart ?? true}
          onChange={(v) => setAc({ allowRestart: v })}
        />
        <ToggleRow
          icon={<Power className="h-3.5 w-3.5" />}
          label="Stop / disable nodes"
          hint="Enables /stop_node, /disable_node, /enable_node."
          checked={ac.allowStopDisable ?? true}
          onChange={(v) => setAc({ allowStopDisable: v })}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <ToggleRow
          icon={<BellRing className="h-3.5 w-3.5" />}
          label="Notify on new accounts"
          hint="Ping admin chat whenever an account is created (panel or bot)."
          checked={ac.notifyNewAccount ?? true}
          onChange={(v) => setAc({ notifyNewAccount: v })}
        />
        <ToggleRow
          icon={<Server className="h-3.5 w-3.5" />}
          label="Notify on node changes"
          hint="Alerts when a node goes offline, is disabled or crosses 80% quota."
          checked={ac.notifyNodeChange ?? true}
          onChange={(v) => setAc({ notifyNodeChange: v })}
        />
      </div>

      <Field
        label="Extra admin chat IDs"
        hint="Comma-separated numeric IDs. The primary admin above always receives everything."
      >
        <Input
          placeholder="e.g. 123456789, -1001112223"
          value={extras}
          onChange={(e) =>
            patch({
              extraAdminChatIds: e.target.value
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
            })

          }
        />
      </Field>

      <div className="rounded-md border border-border/60 bg-muted/30 p-3">
        <div className="mb-2 flex items-center justify-between">
          <p className="text-xs font-semibold">Admin command reference</p>
          <span className="text-xs text-muted-foreground">Send inside the main bot chat</span>
        </div>
        <ul className="divide-y divide-border/50">
          {commands.map((c) => {
            const active = c.gated ? Boolean((ac as any)[c.gated] ?? true) && (ac.enabled ?? true) : (ac.enabled ?? true);
            return (
              <li key={c.cmd} className="flex items-start justify-between gap-3 py-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <code className="rounded bg-background px-1.5 py-0.5 text-xs font-medium">{c.cmd}</code>
                    {!active ? (
                      <Badge variant="outline" className="border-border/60 text-xs text-muted-foreground">disabled</Badge>
                    ) : (
                      <Badge variant="outline" className="border-success/40 text-xs text-success">live</Badge>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">{c.desc}</p>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 shrink-0"
                  onClick={() => {
                    navigator.clipboard?.writeText(c.cmd);
                    toast.success(`Copied ${c.cmd}`, { important: true });
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                </Button>
              </li>
            );
          })}
        </ul>
      </div>
    </SectionCard>
  );
}

function ToggleRow({
  icon, label, hint, checked, onChange,
}: {
  icon: React.ReactNode; label: string; hint: string; checked: boolean; onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-3 rounded-md border border-border/60 bg-muted/20 p-3">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-xs font-medium">
          <span className="text-primary">{icon}</span>
          {label}
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
      </div>
      <Switch checked={checked} onCheckedChange={onChange} />
    </label>
  );
}



function MediaPicker({ kind, url, onKind, onUrl }: {
  kind: string; url: string; onKind: (v: string) => void; onUrl: (v: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [uploadName, setUploadName] = useState<string>("");
  const [dragOver, setDragOver] = useState(false);
  const upload = useMutation({
    mutationFn: async (file: File) => api.bot.upload(file),
    onSuccess: (r: any) => {
      if (!r?.url) { toast.error("Upload returned no URL"); return; }
      onUrl(r.url);
      onKind(r.mediaType || "document");
      toast.success("File uploaded", { important: true });
    },
    onError: (e: any) => toast.error(e?.message || "Upload failed"),
  });
  const handleFile = (file: File) => {
    if (file.size > 45 * 1024 * 1024) { toast.error("Max 45 MB"); return; }
    setUploadName(file.name);
    upload.mutate(file);
  };
  const clear = () => {
    onUrl(""); onKind(""); setUploadName("");
    if (fileRef.current) fileRef.current.value = "";
  };
  return (
    <div className="space-y-2">
      <div
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault(); setDragOver(false);
          const file = e.dataTransfer.files?.[0];
          if (file) handleFile(file);
        }}
        onClick={() => fileRef.current?.click()}
        className={`flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed px-3 py-4 text-sm transition-colors ${
          dragOver ? "border-primary bg-primary/5" : "border-border/60 hover:border-primary/60 hover:bg-muted/30"
        }`}
      >
        {upload.isPending
          ? <Loader2 className="h-4 w-4 animate-spin" />
          : <Upload className="h-4 w-4 text-muted-foreground" />}
        <span className="text-muted-foreground">
          {upload.isPending
            ? "Uploading…"
            : uploadName || (url ? "File attached — click to replace" : "Drop or click to attach anything (max 45 MB)")}
        </span>
        {(url || uploadName) && !upload.isPending ? (
          <Button type="button" variant="ghost" size="icon" className="ml-1 h-6 w-6"
                  onClick={(e) => { e.stopPropagation(); clear(); }} title="Remove">
            <X className="h-3.5 w-3.5" />
          </Button>
        ) : null}
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="*/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleFile(file);
        }}
      />
      <Input
        placeholder="…or paste a direct media URL (https://…)"
        value={url}
        onChange={(e) => {
          onUrl(e.target.value);
          setUploadName("");
          if (e.target.value && !kind) onKind("document");
          if (!e.target.value) onKind("");
        }}
      />
    </div>
  );
}


/* ---------- broadcast ---------- */

type AudienceItem = { id: string; name: string; sub?: string };
type AudienceKind = "users" | "channels" | "groups";

function BroadcastCard() {
  const { data: audience, isLoading } = useQuery({
    queryKey: ["broadcast-audience"],
    queryFn: () => api.bot.broadcastAudience(),
  });
  const [tab, setTab] = useState<AudienceKind>("users");
  const [picked, setPicked] = useState<Record<string, true>>({});
  const [q, setQ] = useState("");
  const [text, setText] = useState("");
  const [medias, setMedias] = useState<Array<{ url: string; kind: string; name?: string }>>([]);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(0);

  const uploadFiles = async (files: File[]) => {
    const list = files.filter((f) => {
      if (f.size > 45 * 1024 * 1024) { toast.error(`${f.name}: exceeds 45 MB`); return false; }
      return true;
    });
    if (list.length === 0) return;
    setUploading((n) => n + list.length);
    for (const f of list) {
      try {
        const r: any = await api.bot.upload(f);
        if (r?.url) {
          setMedias((prev) => [...prev, { url: r.url, kind: r.mediaType || "document", name: f.name }]);
        } else {
          toast.error(`${f.name}: upload returned no URL`);
        }
      } catch (e: any) {
        toast.error(`${f.name}: ${e?.message || "upload failed"}`);
      } finally {
        setUploading((n) => Math.max(0, n - 1));
      }
    }
  };

  const lists = useMemo<Record<AudienceKind, AudienceItem[]>>(() => ({
    users: (audience?.users ?? []).map((u: any) => ({
      id: u.id, name: u.name,
      sub: u.username ? `@${u.username} · ${u.id}` : u.id,
    })),
    channels: (audience?.channels ?? []).map((c: any) => ({
      id: c.id, name: c.title, sub: `Channel · ${c.id}`,
    })),
    groups: (audience?.groups ?? []).map((g: any) => ({
      id: g.id, name: g.title, sub: `${g.type || "Group"} · ${g.id}`,
    })),

  }), [audience]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return lists[tab];
    return lists[tab].filter((i) =>
      i.name.toLowerCase().includes(needle) || (i.sub || "").toLowerCase().includes(needle),
    );
  }, [lists, tab, q]);

  const pickedIds = Object.keys(picked);
  const allInTab = lists[tab].map((i) => i.id);
  const filteredIds = filtered.map((i) => i.id);
  const allSelected = filteredIds.length > 0 && filteredIds.every((id) => picked[id]);

  const send = useMutation({
    mutationFn: () => api.bot.broadcast("custom", text, false,
      medias.length > 0
        ? { medias: medias.map((m) => ({ mediaUrl: m.url, mediaType: m.kind })) }
        : undefined,
      pickedIds),
    onSuccess: (r: any) => {
      const errs: string[] = Array.isArray(r?.errors) ? r.errors : [];
      if ((r?.sent ?? 0) === 0 && (r?.failed ?? 0) > 0) {
        toast.error(`All ${r.failed} sends failed${errs[0] ? ` — ${errs[0]}` : ""}`);
      } else {
        toast.success(`Sent to ${r?.sent ?? 0}/${r?.count ?? 0}${r?.failed ? ` · ${r.failed} failed${errs[0] ? ` (${errs[0]})` : ""}` : ""}`, { important: true });
        setText(""); setMedias([]); setPicked({});
      }
    },
    onError: (e: any) => toast.error(e?.message || "Could not send broadcast"),
  });

  const toggle = (id: string) => setPicked((prev) => {
    const n = { ...prev };
    if (n[id]) delete n[id]; else n[id] = true;
    return n;
  });
  const toggleAllFiltered = () => setPicked((prev) => {
    const n = { ...prev };
    if (allSelected) { for (const id of filteredIds) delete n[id]; }
    else { for (const id of filteredIds) n[id] = true; }
    return n;
  });
  const clearAll = () => setPicked({});

  const disabled = send.isPending || uploading > 0 || pickedIds.length === 0
    || (!text.trim() && medias.length === 0);

  const TABS: Array<{ code: AudienceKind; label: string; count: number }> = [
    { code: "users",    label: "Users",    count: lists.users.length },
    { code: "channels", label: "Channels", count: lists.channels.length },
    { code: "groups",   label: "Groups",   count: lists.groups.length },
  ];

  return (
    <SectionCard
      icon={<MessageSquare className="h-4 w-4 text-primary" />}
      title="Broadcast"
      subtitle="Pick anyone the bot has ever talked to plus every channel and group it's a member of. HTML formatting is supported."
      action={<Badge variant="secondary">{pickedIds.length} selected</Badge>}
    >
      <Field label="Audience">
        <div className="rounded-lg border border-border/60 bg-background/40">
          <div className="flex flex-wrap items-center gap-2 border-b border-border/60 p-2">
            {TABS.map((t) => (
              <Button key={t.code} type="button" size="sm"
                variant={tab === t.code ? "default" : "outline"}
                onClick={() => setTab(t.code)}>
                {t.label} <span className="ml-1.5 opacity-70">{t.count}</span>
              </Button>
            ))}
            <div className="ml-auto flex items-center gap-2">
              <Input placeholder="Search…" className="h-8 w-44"
                value={q} onChange={(e) => setQ(e.target.value)} />
              <Button size="sm" variant="ghost" onClick={toggleAllFiltered}
                disabled={filteredIds.length === 0}>
                {allSelected ? "Unselect all" : "Select all"}
              </Button>
              {pickedIds.length > 0 && (
                <Button size="sm" variant="ghost" onClick={clearAll}>Clear</Button>
              )}
            </div>
          </div>
          <div className="max-h-72 overflow-y-auto p-1">
            {isLoading ? (
              <div className="p-6 text-center text-sm text-muted-foreground">
                <Loader2 className="mx-auto h-4 w-4 animate-spin" />
              </div>
            ) : filtered.length === 0 ? (
              <div className="p-6 text-center text-sm text-muted-foreground">
                {tab === "users"
                  ? "No users have started the bot yet."
                  : `No ${tab} where the bot is a member. Add the bot to a ${tab === "channels" ? "channel" : "group"} so it appears here.`}
              </div>
            ) : filtered.map((item) => {
              const on = !!picked[item.id];
              return (
                <label key={item.id}
                  className={`flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 hover:bg-muted/40 ${on ? "bg-primary/10" : ""}`}>
                  <input type="checkbox" checked={on} onChange={() => toggle(item.id)}
                    className="h-4 w-4 accent-primary" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm">{item.name}</div>
                    {item.sub && <div className="truncate text-xs text-muted-foreground">{item.sub}</div>}
                  </div>
                </label>
              );
            })}
          </div>
          {pickedIds.length > 0 && allInTab.length > 0 && (
            <div className="border-t border-border/60 px-3 py-1.5 text-xs text-muted-foreground">
              {pickedIds.length} of {lists.users.length + lists.channels.length + lists.groups.length} recipients selected
            </div>
          )}
        </div>
      </Field>

      <Field label="Attachments (optional)" hint="Attach one or many files — photos, videos, GIFs, audio, voice, or documents (up to 45 MB each). They'll be sent in order.">
        <div className="space-y-2">
          <div
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault(); setDragOver(false);
              const files = Array.from(e.dataTransfer.files || []);
              if (files.length) uploadFiles(files);
            }}
            onClick={() => fileRef.current?.click()}
            className={`flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed px-3 py-4 text-sm transition-colors ${
              dragOver ? "border-primary bg-primary/5" : "border-border/60 hover:border-primary/60 hover:bg-muted/30"
            }`}
          >
            {uploading > 0
              ? <Loader2 className="h-4 w-4 animate-spin" />
              : <Upload className="h-4 w-4 text-muted-foreground" />}
            <span className="text-muted-foreground">
              {uploading > 0
                ? `Uploading ${uploading} file${uploading === 1 ? "" : "s"}…`
                : "Drop or click to attach one or many files (max 45 MB each)"}
            </span>
          </div>
          <input
            ref={fileRef}
            id="broadcast-attachments"
            name="broadcast-attachments"
            aria-label="Broadcast attachments"
            type="file"
            accept="*/*"
            multiple
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              if (files.length) uploadFiles(files);
              if (fileRef.current) fileRef.current.value = "";
            }}
          />
          {medias.length > 0 && (
            <div className="space-y-1 rounded-md border border-border/60 bg-background/40 p-2">
              {medias.map((m, i) => (
                <div key={`${m.url}-${i}`} className="flex items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-muted/40">
                  <Badge variant="outline" className="shrink-0 text-xs">{m.kind}</Badge>
                  <span className="truncate flex-1 text-muted-foreground">{m.name || m.url}</span>
                  <Button type="button" variant="ghost" size="icon" className="h-6 w-6"
                          onClick={() => setMedias((prev) => prev.filter((_, j) => j !== i))}
                          title="Remove">
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </Field>
      <Field label={medias.length > 0 ? "Caption (optional — sent with the first file)" : "Message"}>
        <Textarea
          rows={5}
          placeholder="Type your message. HTML like <b>, <i>, <code>, <a href> is supported."
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </Field>


      <div className="flex flex-wrap justify-end gap-2 border-t border-border/60 pt-3">
        <Button
          size="sm"
          onClick={() => {
            if (uploading > 0) { toast.error("Wait for uploads to finish"); return; }
            if (!confirm(`Send to ${pickedIds.length} recipient${pickedIds.length === 1 ? "" : "s"}?`)) return;
            send.mutate();
          }}
          disabled={disabled}
        >
          <Send className="mr-1.5 h-3.5 w-3.5" />
          {send.isPending ? "Sending…" : `Send to ${pickedIds.length}`}
        </Button>
      </div>
    </SectionCard>
  );
}

/* ---------- direct message ---------- */

function DirectMessageCard() {
  const { data: users } = useQuery({
    queryKey: ["users"],
    queryFn: () => api.users.list(),
  });
  const [telegramId, setTelegramId] = useState("");
  const [q, setQ] = useState("");
  const [text, setText] = useState("");
  const [mediaType, setMediaType] = useState("");
  const [mediaUrl, setMediaUrl] = useState("");
  const send = useMutation({
    mutationFn: () => api.bot.dm({
      telegramId: telegramId.trim(),
      text,
      ...(mediaType && mediaUrl ? { mediaType, mediaUrl } : {}),
    }),
    onSuccess: () => {
      toast.success("DM delivered", { important: true });
      setText(""); setMediaUrl("");
    },
    onError: (e: any) => toast.error(e?.message || "Could not send"),
  });
  const filtered = useMemo(() => (users || []).filter((u: any) => {
    if (!q.trim()) return true;
    const s = q.toLowerCase();
    return (u.telegramId || "").toLowerCase().includes(s)
        || (u.telegramName || "").toLowerCase().includes(s);
  }).slice(0, 24), [users, q]);
  const disabled = send.isPending || !telegramId.trim()
    || (!text.trim() && !(mediaType && mediaUrl.trim()));

  return (
    <SectionCard
      icon={<Send className="h-4 w-4 text-primary" />}
      title="Direct message"
      subtitle="Send a private Telegram message to a single user."
    >
      <Field label="Recipient">
        <div className="grid gap-2 sm:grid-cols-[1fr_1fr]">
          <Input placeholder="Telegram ID e.g. 123456789"
                 value={telegramId} onChange={(e) => setTelegramId(e.target.value)} />
          <Input placeholder="Search users…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {filtered.length ? (
          <div className="mt-2 flex max-h-32 flex-wrap gap-1.5 overflow-auto rounded-md border p-2">
            {filtered.map((u: any) => (
              <Button
                key={u.telegramId}
                type="button"
                size="sm"
                variant={telegramId === u.telegramId ? "default" : "outline"}
                onClick={() => setTelegramId(u.telegramId)}
              >
                {u.telegramName || u.telegramId}
                <span className="ml-1 text-xs opacity-60">#{u.telegramId.slice(-4)}</span>
              </Button>
            ))}
          </div>
        ) : null}
      </Field>
      <Field label="Media">
        <MediaPicker kind={mediaType} url={mediaUrl} onKind={setMediaType} onUrl={setMediaUrl} />
      </Field>
      <Field label={mediaType ? "Caption (optional)" : "Message"}>
        <Textarea rows={4}
                  placeholder="HTML tags like <b>, <i>, <code>, <a href> are supported."
                  value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      <div className="flex justify-end gap-2 border-t border-border/60 pt-3">
        <Button
          size="sm"
          onClick={() => {
            if (mediaType && !mediaUrl.trim()) { toast.error("Enter the media URL"); return; }
            send.mutate();
          }}
          disabled={disabled}
        >
          <Send className="mr-1.5 h-3.5 w-3.5" />
          {send.isPending ? "Sending…" : "Send message"}
        </Button>
      </div>
    </SectionCard>
  );
}
