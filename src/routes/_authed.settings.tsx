import { ErrorState } from "@/components/error-state";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { Input } from "@/components/ui/input";
import { NumberField } from "@/components/ui/number-field";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import {
  Settings2,
  Network,
  Link2,
  ServerCog,
  ShieldCheck,
  ShieldAlert,
  ShieldX,
  Shield,
  RefreshCw,
  Layers,
} from "lucide-react";
import {
  api,
  type PanelSettings,
  currencyPresets,
  symbolForCurrency,
  getUserCurrency,
  setUserCurrency,
  clearUserCurrency,
  formatMoney,
  getPanelCurrency,
  setPanelCurrency,
} from "@/lib/api";
import { toast } from "@/lib/toast";
import { useEdition } from "@/hooks/use-edition";
import { setPanelEdition } from "@/lib/edition-guard";
import { SettingsSkeleton } from "@/components/skeletons";
import { BRAND_NAME, CLI_NAME, OFFICIAL_REPO_URL } from "@/lib/brand";
import { PageBody, PageHeader } from "@/components/patterns/page";
import { SectionCard } from "@/components/patterns/section-card";
import { IpStrikeAdminCard } from "@/components/ip-strike-admin-card";
import { ScheduledReportsCard } from "@/components/scheduled-reports-card";

function CertStatusBadge({ status }: { status: string }) {
  const s = (status || "").trim();
  if (!s) {
    return (
      <Badge variant="outline" className="gap-1 text-xs">
        <Shield className="h-3 w-3" />
        Not issued
      </Badge>
    );
  }
  const low = s.toLowerCase();
  if (
    low.startsWith("error") ||
    low.includes("failed") ||
    low.includes("missing") ||
    low.includes("timed out")
  ) {
    return (
      <Badge variant="destructive" className="gap-1 text-xs">
        <ShieldX className="h-3 w-3" />
        Invalid
      </Badge>
    );
  }
  const m = s.match(/^(\d+)\/(\d+)\s+host/i);
  if (m) {
    const done = parseInt(m[1], 10),
      total = parseInt(m[2], 10);
    if (total > 0 && done === total) {
      return (
        <Badge className="gap-1 text-xs bg-success/15 text-success border-success/30 hover:bg-success/20">
          <ShieldCheck className="h-3 w-3" />
          Verified · Valid
        </Badge>
      );
    }
    if (done > 0) {
      return (
        <Badge className="gap-1 text-xs bg-warning/15 text-warning border-warning/30 hover:bg-warning/20">
          <ShieldAlert className="h-3 w-3" />
          Partial ({done}/{total})
        </Badge>
      );
    }
    return (
      <Badge variant="destructive" className="gap-1 text-xs">
        <ShieldX className="h-3 w-3" />
        Invalid
      </Badge>
    );
  }
  return (
    <Badge variant="secondary" className="gap-1 text-xs">
      <Shield className="h-3 w-3" />
      {s.length > 32 ? s.slice(0, 32) + "…" : s}
    </Badge>
  );
}

export const Route = createFileRoute("/_authed/settings")({
  head: () => ({
    meta: [
      { title: "Settings — ReignovaX VPN" },
      { name: "description", content: "Manage ReignovaX VPN panel and fleet settings." },
      { property: "og:title", content: "Settings — ReignovaX VPN" },
      { property: "og:description", content: "Manage ReignovaX VPN panel and fleet settings." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: SettingsPage,
});

function SettingsPage() {
  const { data: s } = useQuery({
    queryKey: ["status"],
    queryFn: () => api.system.status(),
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });
  const {
    data: settings,
    isError: settingsFailed,
    refetch: refetchSettings,
  } = useQuery({
    queryKey: ["settings"],
    queryFn: () => api.settings.get(),
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });
  const [f, setF] = useState<any>({});

  const [switchingEdition, setSwitchingEdition] = useState(false);
  const { isBasic } = useEdition();
  useEffect(() => {
    if (!settings) return;
    setF({ ...settings });
  }, [settings]);

  const qc = useQueryClient();

  const save = useMutation({
    onMutate: () => {
      const editionBefore = settings?.panelEdition ?? "advanced";
      if ((f.panelEdition ?? "advanced") !== editionBefore) {
        setSwitchingEdition(true);
        toast.loading("Switching mode, this may take some time…", {
          id: "edition-switch",
          duration: Infinity,
        });
      }
    },
    onError: (e: Error) => {
      toast.dismiss("edition-switch");
      setSwitchingEdition(false);
      toast.error(e?.message || "Action failed");
    },
    mutationFn: async () => {
      const payload = { ...f };
      for (const field of [
        "referralEnabled",
        "sshBanner",
        "sshBannerEnabled",
        "sshServerMessage",
        "sshServerMessageEnabled",
        "tlsPorts",
        "plainPorts",
        "endpoints",
        "xrayUpdateAlerts",
      ])
        delete payload[field];
      const editionBefore = settings?.panelEdition ?? "advanced";
      const saved = await api.settings.save(payload);
      const editionChanged = (payload.panelEdition ?? "advanced") !== editionBefore;
      // The backend cycles the agent/bot itself when a saved setting needs a
      // process restart. Wait for it to answer again so the panel never shows
      // "saved" while the API is still down mid-restart — that silence was
      // what made the Apply button look like it did nothing.
      if (saved?.restarting) {
        for (let i = 0; i < 30; i++) {
          await new Promise((r) => setTimeout(r, 1000));
          try {
            await api.settings.get();
            break;
          } catch {
            /* still restarting */
          }
        }
      }
      return { editionChanged, restarted: Boolean(saved?.restarting) };
    },
    onSuccess: async (res) => {
      if (res?.editionChanged) {
        // Switching edition takes effect immediately: refetch everything so
        // the reseller surface appears/disappears in place, then update the
        // client-side edition guard so it stops/starts short-circuiting the
        // reseller-only calls right away. No panel restart, no rebuild, and
        // nothing is deleted — wallet, payment, account and usage data stay
        // exactly as they are.
        try {
          const fresh = await qc.fetchQuery({
            queryKey: ["settings"],
            queryFn: () => api.settings.get(),
          });
          setPanelEdition((fresh as any)?.panelEdition === "basic" ? "basic" : "advanced");
        } catch {
          /* the invalidateQueries below still recovers this */
        }
        await qc.invalidateQueries();
        toast.dismiss("edition-switch");
        setSwitchingEdition(false);
        toast.success(
          res.restarted
            ? "Edition switched and services restarted automatically. Nothing was deleted."
            : "Edition switched. Applied instantly — no data removed.",
          { important: true },
        );
        return;
      }
      await qc.invalidateQueries();
      toast.success(
        res?.restarted
          ? "Settings applied. Services restarted automatically."
          : "Settings saved. Nginx and TLS will be re-applied.",
        { important: true },
      );
    },
  });
  const [pwd, setPwd] = useState({ current: "", next: "" });
  const changePwd = useMutation({
    onError: (e: Error) => toast.error(e?.message || "Action failed"),
    mutationFn: () => (api.settings as any).changePassword(pwd.current, pwd.next),
    onSuccess: () => {
      toast.success("Password updated", { important: true });
      setPwd({ current: "", next: "" });
    },
  });
  const restart = (svc: string) =>
    api.system
      .restartService(svc)
      .then(() => toast.success(`${svc} restarted`, { important: true }));

  if (!settings) {
    if (!settingsFailed) return <SettingsSkeleton />;
    return (
      <PageBody>
        <PageHeader title="Settings" />
        <ErrorState
          title="Settings unavailable"
          message="The panel could not load your settings."
          onRetry={() => void refetchSettings()}
        />
      </PageBody>
    );
  }
  return (
    <PageBody>
      <PageHeader
        icon={Settings2}
        title="Settings"
        description="Panel, network, billing, subscription and system controls."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline">
              <Link to="/protocols">
                <Layers className="mr-1.5 h-4 w-4" /> Protocol settings
              </Link>
            </Button>
            <Button onClick={() => save.mutate()} disabled={save.isPending}>
              Apply all settings
            </Button>
          </div>
        }
      />

      <Tabs defaultValue="general" className="space-y-4">
        <TabsList className="grid w-full grid-cols-2 gap-1 sm:grid-cols-3 xl:grid-cols-5">
          <TabsTrigger value="general" className="gap-1">
            <Settings2 className="h-3.5 w-3.5" /> General
          </TabsTrigger>
          <TabsTrigger value="network" className="gap-1">
            <Network className="h-3.5 w-3.5" /> Network
          </TabsTrigger>
          <TabsTrigger value="accounts" className="gap-1">
            <ShieldAlert className="h-3.5 w-3.5" /> Accounts &amp; limits
          </TabsTrigger>
          <TabsTrigger value="subscription" className="gap-1">
            <Link2 className="h-3.5 w-3.5" /> Subscription
          </TabsTrigger>
          <TabsTrigger value="system" className="gap-1">
            <ServerCog className="h-3.5 w-3.5" /> System
          </TabsTrigger>
        </TabsList>

        <TabsContent value="general" className="space-y-4">
          <SectionCard title="Panel edition">
            <div className="grid max-w-sm grid-cols-1 gap-3">
              <div className="space-y-1.5">
                <Label>Edition</Label>
                <Select
                  value={f.panelEdition ?? "advanced"}
                  onValueChange={(v) => setF({ ...f, panelEdition: v })}
                  disabled={switchingEdition}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="basic">Basic — core tools</SelectItem>
                    <SelectItem value="advanced">Advanced — core &amp; reseller tools</SelectItem>
                  </SelectContent>
                </Select>
                {switchingEdition && (
                  <p className="flex items-center gap-2 text-xs font-medium text-warning">
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    Switching mode, this may take some time…
                  </p>
                )}
              </div>
            </div>
          </SectionCard>

          <SectionCard title="Panel">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:max-w-4xl lg:grid-cols-[minmax(0,1.7fr)_minmax(0,0.7fr)_minmax(0,1fr)]">
              <div className="space-y-1.5">
                <Label>Panel main domain</Label>
                <Input
                  value={f.domain ?? ""}
                  onChange={(e) => setF({ ...f, domain: e.target.value })}
                />
                <p className="text-xs text-muted-foreground">
                  Used as the default host for every protocol until overridden below.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label>Primary HTTPS port</Label>
                <NumberField
                  value={f.port ?? 443}
                  onChange={(e) => setF({ ...f, port: +e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Panel Traffic Limit (GiB)</Label>
                <NumberField
                  min={0}
                  placeholder="0 (unlimited)"
                  value={f.panelDataLimitGiB ?? 0}
                  onChange={(e) => setF({ ...f, panelDataLimitGiB: Number(e.target.value) || 0 })}
                />
                <p className="text-xs text-muted-foreground">
                  Soft limit for panel alerts (0 = unmetered).
                </p>
              </div>
            </div>
          </SectionCard>

          <SectionCard title="Panel timezone">
            <div className="grid grid-cols-1 gap-3 sm:max-w-3xl sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>IANA timezone</Label>
                <Input
                  list="tz-list"
                  placeholder="UTC"
                  value={f.timezone ?? "UTC"}
                  onChange={(e) => setF({ ...f, timezone: e.target.value })}
                />
                <datalist id="tz-list">
                  {[
                    "UTC",
                    "Asia/Karachi",
                    "Asia/Kolkata",
                    "Asia/Dubai",
                    "Asia/Tehran",
                    "Asia/Riyadh",
                    "Asia/Baghdad",
                    "Asia/Tashkent",
                    "Asia/Dhaka",
                    "Asia/Bangkok",
                    "Asia/Singapore",
                    "Asia/Hong_Kong",
                    "Asia/Shanghai",
                    "Asia/Tokyo",
                    "Asia/Seoul",
                    "Asia/Jakarta",
                    "Asia/Manila",
                    "Australia/Sydney",
                    "Australia/Perth",
                    "Europe/London",
                    "Europe/Berlin",
                    "Europe/Paris",
                    "Europe/Madrid",
                    "Europe/Amsterdam",
                    "Europe/Rome",
                    "Europe/Istanbul",
                    "Europe/Moscow",
                    "Africa/Cairo",
                    "Africa/Johannesburg",
                    "Africa/Lagos",
                    "America/New_York",
                    "America/Chicago",
                    "America/Denver",
                    "America/Los_Angeles",
                    "America/Toronto",
                    "America/Sao_Paulo",
                    "America/Mexico_City",
                    "Pacific/Auckland",
                  ].map((z) => (
                    <option key={z} value={z} />
                  ))}
                </datalist>
              </div>
              <div className="space-y-1.5">
                <Label>Preview</Label>
                <div className="rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-sm mono">
                  {(() => {
                    try {
                      return new Intl.DateTimeFormat("en-GB", {
                        timeZone: f.timezone || "UTC",
                        dateStyle: "medium",
                        timeStyle: "medium",
                      }).format(new Date());
                    } catch {
                      return "Invalid timezone";
                    }
                  })()}
                </div>
              </div>
            </div>
          </SectionCard>
          <SectionCard title="Contact &amp; source links">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:max-w-4xl">
              <div className="space-y-1.5">
                <Label>Telegram contact</Label>
                <Input
                  placeholder="https://t.me/yourhandle or @yourhandle"
                  value={f.contactTelegram ?? ""}
                  onChange={(e) => setF({ ...f, contactTelegram: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label>WhatsApp / support link</Label>
                <Input
                  placeholder="https://wa.me/1234567890"
                  value={f.contactWhatsapp ?? ""}
                  onChange={(e) => setF({ ...f, contactWhatsapp: e.target.value })}
                />
              </div>
              <div className="space-y-1.5 md:col-span-2">
                <Label>Official repository</Label>
                <div className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/30 px-3 py-2">
                  <a
                    className="mono truncate text-xs text-primary"
                    href={OFFICIAL_REPO_URL}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {OFFICIAL_REPO_URL}
                  </a>
                  <Badge variant="secondary" className="shrink-0 text-micro">
                    Locked
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  Run <code className="mono">{CLI_NAME} update</code> on the VPS to install the
                  latest commit from the configured branch.
                </p>
              </div>
            </div>
          </SectionCard>

          <SectionCard
            title="Local storage"
            subtitle="Browser data cached by this console on this device"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="max-w-xl text-xs leading-relaxed text-muted-foreground">
                Clears cached console data, saved timezone and currency preferences, and offline
                caches in this browser, then reloads the page.
              </p>
              <Button
                variant="outline"
                onClick={async () => {
                  if (typeof window === "undefined") return;
                  if (!window.confirm("Clear cached panel data in this browser and reload?"))
                    return;
                  try {
                    window.localStorage.clear();
                  } catch {
                    /* ignore */
                  }
                  try {
                    window.sessionStorage.clear();
                  } catch {
                    /* ignore */
                  }
                  try {
                    if (typeof caches !== "undefined") {
                      const keys = await caches.keys();
                      await Promise.all(keys.map((k) => caches.delete(k).catch(() => null)));
                    }
                  } catch {
                    /* ignore */
                  }
                  window.location.reload();
                }}
              >
                Clear local storage
              </Button>
            </div>
          </SectionCard>
        </TabsContent>

        <TabsContent value="network" className="space-y-4">
          <SectionCard title="Panel delivery — direct domain">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Direct domain (DNS-only — panel + API)</Label>
                <Input
                  className="mono"
                  placeholder="panel.example.com"
                  value={f.directDomain ?? ""}
                  onChange={(e) => setF({ ...f, directDomain: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Direct API port</Label>
                <NumberField
                  min={1}
                  max={65535}
                  value={f.directPort ?? 443}
                  onChange={(e) => setF({ ...f, directPort: Number(e.target.value) || 443 })}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Cloudflare API token (Zone → DNS → Edit)</Label>
              <Input
                className="mono"
                type="password"
                placeholder={f.cloudflareToken ? "•••••••• (saved)" : "cf token"}
                value={f.cloudflareToken === "***" ? "" : (f.cloudflareToken ?? "")}
                onChange={(e) => setF({ ...f, cloudflareToken: e.target.value })}
              />
              <p className="text-xs text-muted-foreground">
                Optional — used for DNS-01 certificate issuance. Leave blank to keep the saved
                token.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending}>
                Save &amp; apply nginx
              </Button>
            </div>
          </SectionCard>
        </TabsContent>

        <TabsContent value="accounts" className="space-y-4">
          <SectionCard title="Auto-suspend">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="h-4 w-4"
                checked={f.autoSuspend ?? true}
                onChange={(e) => setF({ ...f, autoSuspend: e.target.checked })}
              />
              Auto-suspend expired / over-quota accounts
            </label>
          </SectionCard>

          <SectionCard
            title={
              <span className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-primary" /> IP Strike Policy
              </span>
            }
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Enforcement Mode</Label>
                <Select
                  value={
                    f.ipLimitAction === "warn" || !f.ipLimitAction
                      ? "kill"
                      : f.ipLimitAction === "warning_suspend"
                        ? "suspend"
                        : (f.ipLimitAction as string)
                  }
                  onValueChange={(v) => setF({ ...f, ipLimitAction: v as never })}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select mode" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="kill">Kill connections only</SelectItem>
                    <SelectItem value="kill_ban">Kill connections + ban old IP</SelectItem>
                    <SelectItem value="reject_new">Reject new IP (line is full)</SelectItem>
                    <SelectItem value="suspend">Suspend account on all nodes</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {(f.ipLimitAction === "kill" || f.ipLimitAction === "warn" || !f.ipLimitAction) &&
                    "The surplus device's sessions are dropped. No address is firewalled, the account keeps working and its usage keeps counting."}
                  {f.ipLimitAction === "kill_ban" &&
                    "The surplus device is dropped and its address is banned for the ban duration below. A new address may still connect to the same account."}
                  {f.ipLimitAction === "reject_new" &&
                    "The devices already connected keep their slots; a new address is refused until one of them frees up."}
                  {(f.ipLimitAction === "suspend" || f.ipLimitAction === "warning_suspend") &&
                    "The account itself is restricted on every node after the allowed warnings, until the cooldown expires or an admin clears the strike."}
                </p>
              </div>

              {(f.ipLimitAction === "suspend" || f.ipLimitAction === "warning_suspend") && (
                <div className="space-y-1.5">
                  <Label>Warnings before Suspension</Label>
                  <NumberField
                    min={0}
                    max={10}
                    value={f.ipLimitMaxWarnings ?? 2}
                    onChange={(e) => setF({ ...f, ipLimitMaxWarnings: Number(e.target.value) })}
                  />
                  <p className="text-xs text-muted-foreground">
                    0 = suspend on the first violation.
                  </p>
                </div>
              )}

              <div className="space-y-1.5">
                <Label>Violation Grace Time (Minutes)</Label>
                <NumberField
                  min={0}
                  max={1440}
                  value={f.ipLimitGraceTimeMins ?? 60}
                  onChange={(e) => setF({ ...f, ipLimitGraceTimeMins: Number(e.target.value) })}
                />
                <p className="text-xs text-muted-foreground">
                  Cooldown period between strikes (strikes aren't counted during this time). Also
                  how long an account restriction lasts.
                </p>
              </div>

              {f.ipLimitAction !== "kill" && (
                <div className="space-y-1.5">
                  <Label>Device Ban Duration (Minutes)</Label>
                  <NumberField
                    min={1}
                    max={1440}
                    value={f.ipBanMinutes ?? 10}
                    onChange={(e) => setF({ ...f, ipBanMinutes: Number(e.target.value) })}
                  />
                  <p className="text-xs text-muted-foreground">
                    How long the offending device stays blocked on the node before it may reconnect.
                    Bans are never permanent.
                  </p>
                </div>
              )}

              <div className="space-y-1.5 sm:col-span-2">
                <Label>Never-Ban IP Allowlist</Label>
                <div className="flex gap-2">
                  <Input
                    placeholder="203.0.113.10, 198.51.100.4"
                    value={f.ipBanSafeIps ?? ""}
                    onChange={(e) => setF({ ...f, ipBanSafeIps: e.target.value })}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={async () => {
                      const response = await fetch("/api/panel/session-ip");
                      const result = (await response.json().catch(() => ({}))) as { ip?: string };
                      const ip = result.ip?.trim();
                      if (!response.ok || !ip) {
                        toast.error("Could not determine this admin session's IP address.");
                        return;
                      }
                      const ips = (f.ipBanSafeIps ?? "").split(/[\s,]+/).filter(Boolean);
                      if (!ips.includes(ip)) setF({ ...f, ipBanSafeIps: [...ips, ip].join(", ") });
                      toast.success(
                        `${ip} added to the never-ban allowlist. Apply IP Policy to save it.`,
                        { important: true },
                      );
                    }}
                  >
                    Add my IP
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">Separate addresses with commas.</p>
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending}>
                Apply IP Policy
              </Button>
            </div>
          </SectionCard>

          <IpStrikeAdminCard />

          {!isBasic && (
            <SectionCard
              title="Free trials"
              subtitle="One free account per Telegram user, auto-deleted at expiry."
              meta={
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={!!f.trialsEnabled}
                    onChange={(e) => setF({ ...f, trialsEnabled: e.target.checked })}
                  />
                  Enabled
                </label>
              }
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>Duration (hours)</Label>
                  <NumberField
                    min={1}
                    value={f.trialDurationHours ?? 1}
                    onChange={(e) => setF({ ...f, trialDurationHours: Number(e.target.value) })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Quota (GB, 0 = unlimited)</Label>
                  <NumberField
                    min={0}
                    value={f.trialQuotaGb ?? 10}
                    onChange={(e) => setF({ ...f, trialQuotaGb: Number(e.target.value) })}
                  />
                </div>
              </div>
            </SectionCard>
          )}
        </TabsContent>

        <TabsContent value="subscription" className="space-y-4">
          <SectionCard title="Subscription links">
            <label className="flex items-center gap-2 text-sm rounded-lg border border-border/60 bg-muted/30 px-3 py-2">
              <input
                type="checkbox"
                checked={f.subscriptionEnabled !== false}
                onChange={(e) => setF({ ...f, subscriptionEnabled: e.target.checked })}
              />
              <span className="font-medium">Enable public subscription pages</span>
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Profile title</Label>
                <Input
                  value={f.subscriptionTitle ?? BRAND_NAME}
                  onChange={(e) => setF({ ...f, subscriptionTitle: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Update interval (hours)</Label>
                <NumberField
                  min={1}
                  max={720}
                  value={f.subscriptionUpdateHours ?? 12}
                  onChange={(e) => setF({ ...f, subscriptionUpdateHours: Number(e.target.value) })}
                />
              </div>
              <div className="sm:col-span-2 space-y-1.5">
                <Label>Support URL (optional)</Label>
                <Input
                  placeholder="https://t.me/your_support"
                  value={f.subscriptionSupportUrl ?? ""}
                  onChange={(e) => setF({ ...f, subscriptionSupportUrl: e.target.value })}
                />
              </div>
              <div className="sm:col-span-2 space-y-1.5">
                <Label>Landing page URL (optional)</Label>
                <Input
                  placeholder="Leave empty to use the built-in landing page"
                  value={f.subscriptionLandingUrl ?? ""}
                  onChange={(e) => setF({ ...f, subscriptionLandingUrl: e.target.value })}
                />
              </div>

              <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/20 p-3">
                <div>
                  <div className="text-sm font-medium">Support chat bot</div>
                  <p className="text-xs text-muted-foreground">
                    The <span className="mono">/sub</span> page shows a "Support" button that
                    deep-links to your support bot.
                  </p>
                </div>
                <Button asChild size="sm" variant="outline">
                  <Link to="/bot">Configure on the Bot page</Link>
                </Button>
              </div>

              <div className="sm:col-span-2 rounded-lg border border-border/60 bg-muted/20 p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-medium">Public subscription host</div>
                    <p className="text-xs text-muted-foreground">
                      Serve <span className="mono">/sub/&#123;token&#125;</span> on a dedicated
                      domain (great for nginx on :443 with path <span className="mono">/sub</span>).
                      Leave empty to keep using the panel URL.
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      const t = toast.loading("Requesting certificate…");
                      try {
                        const r = await api.settings.issueSubscriptionCert();
                        toast.dismiss(t);
                        (r.ok ? toast.success : toast.error)(r.message);
                        qc.invalidateQueries({ queryKey: ["settings"] });
                      } catch (e: any) {
                        toast.dismiss(t);
                        toast.error(
                          e?.message ??
                            "Cert request failed. Panel keeps working on the old domain.",
                        );
                      }
                    }}
                  >
                    Generate certificate
                  </Button>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
                  <div className="space-y-1.5">
                    <Label>Domain</Label>
                    <Input
                      placeholder="sub.example.com"
                      value={f.subscriptionPublicDomain ?? ""}
                      onChange={(e) => setF({ ...f, subscriptionPublicDomain: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Port</Label>
                    <NumberField
                      min={1}
                      max={65535}
                      value={f.subscriptionPublicPort ?? 443}
                      onChange={(e) =>
                        setF({ ...f, subscriptionPublicPort: Number(e.target.value) })
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Path</Label>
                    <Input
                      placeholder="/sub"
                      value={f.subscriptionPublicPath ?? "/sub"}
                      onChange={(e) => setF({ ...f, subscriptionPublicPath: e.target.value })}
                    />
                  </div>
                </div>
                {f.subscriptionCertStatus ? (
                  <p
                    className={`text-xs ${f.subscriptionCertStatus.startsWith("error") ? "text-destructive" : "text-muted-foreground"}`}
                  >
                    Cert status: {f.subscriptionCertStatus}
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    On <span className="mono">:443</span> with path{" "}
                    <span className="mono">/sub</span>, nginx recognises the request correctly. Any
                    other port works too. If cert issuance fails, the panel keeps serving{" "}
                    <span className="mono">/sub</span> links on the old domain.
                  </p>
                )}
              </div>

              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <input
                  type="checkbox"
                  checked={f.subscriptionIncludeUsage !== false}
                  onChange={(e) => setF({ ...f, subscriptionIncludeUsage: e.target.checked })}
                />
                Include usage in header
              </label>
              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <input
                  type="checkbox"
                  checked={f.subscriptionIncludeExpiry !== false}
                  onChange={(e) => setF({ ...f, subscriptionIncludeExpiry: e.target.checked })}
                />
                Include expiry in header
              </label>
              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <input
                  type="checkbox"
                  checked={!!f.subscriptionShowRaw}
                  onChange={(e) => setF({ ...f, subscriptionShowRaw: e.target.checked })}
                />
                Show connection links
              </label>
            </div>
          </SectionCard>
        </TabsContent>

        <TabsContent value="system" className="space-y-4">
          <SectionCard title="System">
            <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
              <Field label="Hostname" value={s?.hostname} />
              <Field label="IPv4" value={s?.ipv4} />
            </div>
          </SectionCard>
          <SectionCard title="Change admin password">
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Current</Label>
                <Input
                  type="password"
                  value={pwd.current}
                  onChange={(e) => setPwd({ ...pwd, current: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label>New password</Label>
                <Input
                  type="password"
                  value={pwd.next}
                  onChange={(e) => setPwd({ ...pwd, next: e.target.value })}
                />
              </div>
            </div>
            <Button
              className="mt-4"
              onClick={() => changePwd.mutate()}
              disabled={!pwd.current || !pwd.next}
            >
              Update password
            </Button>
          </SectionCard>
          <ScheduledReportsCard />
          <SectionCard title="Danger zone" className="border-destructive/40">
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => restart("autoscript-agent")}>
                Restart agent
              </Button>
              <Button variant="outline" onClick={() => restart("autoscript-bot")}>
                Restart bot
              </Button>
            </div>
          </SectionCard>
        </TabsContent>
      </Tabs>
    </PageBody>
  );
}

function Field({ label, value }: { label: string; value?: string | number }) {
  return (
    <div className="space-y-1">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="rounded-md border bg-muted/40 px-3 py-2 font-mono text-sm">
        {value ?? "—"}
      </div>
    </div>
  );
}
