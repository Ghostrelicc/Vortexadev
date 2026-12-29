import { Link, useRouterState, useNavigate } from "@tanstack/react-router";
import {
  LayoutDashboard, Users, ScrollText, Settings, LogOut, Menu, ChevronRight,
  CreditCard, Package, Bot, Activity, Cloud, HardDrive, BellRing, Search,
  Wallet, FileText, ShieldCheck, ShieldOff, Route as RouteIcon, Share2,
  MessageCircle, TicketPercent, Ticket, Network, Globe2,
  Compass, UserCog, Receipt, Server, Wrench, Building2, PanelLeftClose, PanelLeftOpen,
  Layers, Radio, ShoppingBag, X, Sun, Moon, Rows3, Rows4, Keyboard,
  Link2, RotateCcw, UserPlus, Command, ArrowDown, ArrowUp, Check, Download, WifiOff,
} from "lucide-react";

import { clearSessionCache } from "@/lib/session";
import { BuildInfoDialog } from "@/components/build-info-dialog";
import { NotificationInbox } from "@/components/notification-inbox";
import { RouteProgress } from "@/components/route-progress";
import { PageSkeleton } from "@/components/page-skeleton";
import { CommandPalette, useCommandPalette, type PaletteGroup, type PaletteItem } from "@/components/command-palette";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { listNodes, useNodes, liveStatus, isNodeUp } from "@/lib/nodes-store";
import { toggleDensity, toggleTheme, useUiPrefs } from "@/lib/ui-prefs";
import { LANGUAGES, useTranslation } from "@/lib/i18n";
import { useInstallPrompt, useOnlineStatus } from "@/hooks/use-install-prompt";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { api } from "@/lib/api";

import { useBrand } from "@/hooks/use-brand";
import { useEdition, ADVANCED_ONLY_NAV_GROUPS, ADVANCED_ONLY_ROUTES } from "@/hooks/use-edition";
import { useNodeOfflineWatcher } from "@/hooks/use-node-offline-watcher";
import { useNodeEventsWatcher } from "@/hooks/use-node-events-watcher";
import { useNodeNicQuotaWatcher } from "@/hooks/use-node-nic-quota-watcher";
import { useXrayUpdateWatcher } from "@/hooks/use-xray-update-watcher";
import { useAutomationWatcher } from "@/hooks/use-automation-watcher";
import { useQuotaWatcher } from "@/hooks/use-quota-watcher";
import { useFleetBootBenchmark } from "@/hooks/use-fleet-boot-benchmark";
import { useAlertRuleEngine } from "@/hooks/use-alert-rule-engine";
import { startPresenceSync } from "@/lib/user-presence-store";

import {
  startPanelMirror, flushPanelMirror, isPanelMirrorHydrated,
  PANEL_MIRROR_HYDRATED, PANEL_MIRROR_SYNCED,
} from "@/lib/panel-mirror";
import { hasWarmPanelState } from "@/lib/panel-storage";
import { toast } from "@/lib/toast";
import { useRealtime } from "@/hooks/use-realtime";

type NavItem = { to: string; label: string; icon: typeof Users };
type NavGroup = { label: string; icon: typeof Users; items: NavItem[] };

const groups: NavGroup[] = [
  {
    label: "Overview",
    icon: Compass,
    items: [
      { to: "/",            label: "Overview",      icon: LayoutDashboard },
      { to: "/connections", label: "Live sessions", icon: Activity },
      { to: "/alerts",      label: "Alerts",        icon: BellRing },
    ],
  },
  {
    label: "Customers",
    icon: UserCog,
    items: [
      { to: "/accounts", label: "Accounts",    icon: Users },
      { to: "/users",    label: "Bot clients", icon: Bot },
      { to: "/plans",    label: "Plans",       icon: Package },
      { to: "/support",  label: "Support",     icon: MessageCircle },
    ],
  },
  {
    label: "Billing",
    icon: Receipt,
    items: [
      { to: "/payments",     label: "Payments",     icon: CreditCard },
      { to: "/purchased-accounts", label: "Purchased accounts", icon: ShoppingBag },
      { to: "/invoices",     label: "Invoices",     icon: FileText },
      { to: "/wallet",       label: "Wallet",       icon: Wallet },
      { to: "/gifts",        label: "Gift coupons", icon: TicketPercent },
      { to: "/redeem-codes", label: "Redeem codes", icon: Ticket },
      { to: "/referrals",    label: "Referrals",    icon: Share2 },
    ],
  },
  {
    label: "Nodes",
    icon: Server,
    items: [
      { to: "/nodes",          label: "Servers",    icon: Server },
      { to: "/node-analytics", label: "Node earnings",  icon: Receipt },
      { to: "/providers",      label: "Providers",  icon: Building2 },
      { to: "/infrastructure", label: "Infrastructure", icon: Wrench },
    ],
  },
  {
    label: "Configs",
    icon: Layers,
    items: [
      { to: "/configs",   label: "Connection profiles", icon: Layers },
      { to: "/protocols", label: "Protocols", icon: Radio },
    ],
  },
  {
    label: "Network",
    icon: Network,
    items: [
      { to: "/hosts",     label: "Hosts",     icon: Network },
      { to: "/addresses", label: "Addresses", icon: Globe2 },
      { to: "/cdns",      label: "CDNs",      icon: Cloud },
      { to: "/routing",   label: "Routing policies", icon: RouteIcon },
      { to: "/blocklist", label: "Blocklist", icon: ShieldOff },
    ],
  },
  {
    label: "System",
    icon: Wrench,
    items: [
      { to: "/settings", label: "Settings",     icon: Settings },
      { to: "/bot",      label: "Telegram bot", icon: Bot },
      { to: "/logs",     label: "Logs",         icon: ScrollText },
      { to: "/backups",  label: "Backups",      icon: HardDrive },
    ],
  },
];

const allItems = groups.flatMap((g) => g.items);

function fmtTickerBps(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "0";
  const units = ["bps", "Kbps", "Mbps", "Gbps"];
  let i = 0;
  let v = bps;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

type RecentPaletteEntry = { kind: "page" | "account" | "node"; id: string; label: string; hint?: string };
const RECENT_PALETTE_KEY = "ui:palette:recent:v1";

function readRecentPalette(): RecentPaletteEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_PALETTE_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((e): e is RecentPaletteEntry =>
      e && (e.kind === "page" || e.kind === "account" || e.kind === "node")
      && typeof e.id === "string" && typeof e.label === "string",
    ).slice(0, 6);
  } catch {
    return [];
  }
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => { setCollapsed(localStorage.getItem("shell:collapsed") === "1"); }, []);
  const toggleCollapsed = () => setCollapsed((c) => { localStorage.setItem("shell:collapsed", c ? "0" : "1"); return !c; });
  const palette = useCommandPalette();
  const prefs = useUiPrefs();
  const { t, lang, dir, setLang } = useTranslation();
  const { canInstall, install } = useInstallPrompt();
  const online = useOnlineStatus();
  const tickerNodes = useNodes();
  const tickerConnections = useQuery({
    queryKey: ["connections"],
    queryFn: () => api.connections.list(),
    staleTime: 5_000,
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
  });
  const ticker = useMemo(() => {
    const total = tickerNodes.length;
    const onlineCount = tickerNodes.filter((n) => isNodeUp(liveStatus(n))).length;
    let down = 0;
    let up = 0;
    for (const c of tickerConnections.data ?? []) {
      down += c.downBps || 0;
      up += c.upBps || 0;
    }
    return { total, online: onlineCount, down, up, sessions: (tickerConnections.data ?? []).length };
  }, [tickerNodes, tickerConnections.data]);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [shortcut, setShortcut] = useState("Ctrl K");
  useEffect(() => {
    if (/Mac|iPhone|iPad|iPod/i.test(navigator.platform)) setShortcut("⌘K");
  }, []);
  // The sidebar is a fixed drawer below `lg`. Keep off-screen links out of the
  // tab order (inert) and lock the page behind the open drawer, so keyboard
  // users never land on invisible navigation and touch users cannot scroll the
  // page underneath the menu.
  const [desktopNav, setDesktopNav] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const sync = () => {
      setDesktopNav(mq.matches);
      // Growing past the drawer breakpoint hides the backdrop; drop the open
      // state too so the scroll lock is released.
      if (mq.matches) setOpen(false);
    };
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  // Move focus into the drawer when it opens and hand it back to the opener on
  // close, so the keyboard position never disappears with the panel.
  const closeNavRef = useRef<HTMLButtonElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) closeNavRef.current?.focus();
    // `offsetParent` is null for the lg:hidden opener after a resize, where
    // focus() would silently do nothing anyway.
    else if (wasOpen.current && menuButtonRef.current?.offsetParent) menuButtonRef.current.focus();
    wasOpen.current = open;
  }, [open]);

  const brand = useBrand();
  const { isBasic } = useEdition();
  const navigate = useNavigate();

  useNodeOfflineWatcher();
  useNodeEventsWatcher();
  useNodeNicQuotaWatcher();
  useXrayUpdateWatcher();
  useAutomationWatcher();
  useQuotaWatcher();
  useFleetBootBenchmark();
  useAlertRuleEngine();

  useEffect(() => { startPresenceSync(); }, []);

  useEffect(() => {
    if (!isBasic) return;
    if (ADVANCED_ONLY_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`))) {
      navigate({ to: "/", replace: true });
    }
  }, [isBasic, pathname, navigate]);

  const [, setMirrorRev] = useState(0);
  const [stateReady, setStateReady] = useState(
    () => isPanelMirrorHydrated() || hasWarmPanelState(),
  );

  useEffect(() => {
    startPanelMirror();
    if (isPanelMirrorHydrated()) setStateReady(true);
    const onHydrated = () => { setStateReady(true); setMirrorRev((n) => n + 1); };
    const onSynced = () => setMirrorRev((n) => n + 1);
    const failsafe = window.setTimeout(() => setStateReady(true), 200);
    const onHide = () => { if (document.visibilityState === "hidden") flushPanelMirror(); };
    window.addEventListener(PANEL_MIRROR_HYDRATED, onHydrated);
    window.addEventListener(PANEL_MIRROR_SYNCED, onSynced);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flushPanelMirror);
    return () => {
      window.clearTimeout(failsafe);
      window.removeEventListener(PANEL_MIRROR_HYDRATED, onHydrated);
      window.removeEventListener(PANEL_MIRROR_SYNCED, onSynced);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flushPanelMirror);
    };
  }, []);

  const qc = useQueryClient();
  const { data: me } = useQuery({ queryKey: ["me"], queryFn: () => api.auth.me(), staleTime: Infinity });
  const alertQuery = useQuery({
    queryKey: ["alerts"], queryFn: () => api.alerts.list(), staleTime: 25_000, refetchInterval: 30_000,
  });
  const openAlerts = (alertQuery.data ?? []).filter(a => !a.acknowledged);
  const unread = openAlerts.length;
  const supportFeed = useRealtime(["support.changed"], () => {
    void qc.invalidateQueries({ queryKey: ["support"] }, { cancelRefetch: false });
  });
  const inbox = useQuery({
    queryKey: ["support", "unread"], queryFn: () => api.support.unread(),
    refetchInterval: supportFeed.connected ? 60_000 : 12_000,
  });
  const unreadSupport = inbox.data?.count ?? 0;
  useEffect(() => {
    if (supportFeed.connected) void qc.invalidateQueries({ queryKey: ["support"] }, { cancelRefetch: false });
  }, [qc, supportFeed.connected]);
  const pending = useQuery({
    queryKey: ["payments", "pending-summary"], queryFn: () => api.payments.pendingSummary(),
    enabled: !isBasic, refetchInterval: 15_000, staleTime: 12_000,
  });
  const pendingCount = isBasic ? 0 : pending.data?.count ?? 0;
  const previousPending = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!pending.data?.latest || isBasic) return;
    const ids = new Set(pending.data.latest);
    if (previousPending.current && pending.data.latest[0] && !previousPending.current.has(pending.data.latest[0])) {
      toast.info("💳 New payment to review", {
        id: "payments-review", description: "Check the payment proof before approving the order.",
        action: { label: "Review", onClick: () => void navigate({ to: "/payments" }) },
      });
    }
    previousPending.current = ids;
  }, [navigate, pending.data, isBasic]);
  // Open server-side critical alerts surface once per login as a toast, after
  // the alerts query lands. Earlier sessions already toasted the same ids, so
  // a page refresh does not repeat it; new criticals arriving while the panel
  // is open still toast below.
  const LOGIN_ALERT_TOAST_KEY = "ui:alert-toast-seen:v1";
  const loginCriticalSeen = useRef<Set<string> | null>(null);
  const readLoginCriticalSeen = (): Set<string> => {
    try {
      const raw = JSON.parse(localStorage.getItem(LOGIN_ALERT_TOAST_KEY) || "[]");
      return new Set(Array.isArray(raw) ? (raw as string[]) : []);
    } catch { return new Set(); }
  };
  const previousCritical = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!alertQuery.data) return;
    const critical = alertQuery.data.filter(a => !a.acknowledged && a.level === "critical");
    if (loginCriticalSeen.current === null) {
      // First alerts response after the shell mounts (login / hard reload).
      const seenBefore = readLoginCriticalSeen();
      const freshForLogin = critical.filter(a => !seenBefore.has(a.id));
      if (freshForLogin.length) {
        toast.error(
          freshForLogin.length === 1
            ? "🚨 " + (freshForLogin[0].source || "System alert")
            : "🚨 " + freshForLogin.length + " critical alerts",
          {
            id: "critical-alerts", important: true, inbox: false,
            description: freshForLogin.slice(0, 3).map(a => a.message).join("\n"),
            action: { label: "Review", onClick: () => void navigate({ to: "/alerts" }) },
          },
        );
      }
      try {
        localStorage.setItem(LOGIN_ALERT_TOAST_KEY, JSON.stringify([...new Set([...seenBefore, ...critical.map(a => a.id)])].slice(-200)));
      } catch { /* quota */ }
      loginCriticalSeen.current = new Set(critical.map(a => a.id));
      previousCritical.current = new Set(critical.map(a => a.id));
      return;
    }
    const incoming = critical.filter(a => !previousCritical.current?.has(a.id));
    if (incoming.length) {
      toast.error(incoming.length === 1 ? "🚨 " + (incoming[0].source || "System alert") : "🚨 " + incoming.length + " critical alerts", {
        id: "critical-alerts", important: true, inbox: false, description: incoming[0].message,
        action: { label: "Review", onClick: () => void navigate({ to: "/alerts" }) },
      });
    }
    previousCritical.current = new Set(critical.map(a => a.id));
  }, [alertQuery.data, navigate]);

  const logout = useMutation({
    onError: (e: Error) => toast.error(e?.message || "Action failed"),
    mutationFn: async () => {
      try { await api.auth.logout(); } finally { clearSessionCache(); }
    },
    onSuccess: async () => {
      await qc.cancelQueries();
      qc.clear();
      clearSessionCache();
      navigate({ to: "/login", replace: true });
    },
  });

  const visibleGroups = isBasic
    ? groups
        .filter((g) => !ADVANCED_ONLY_NAV_GROUPS.includes(g.label))
        .map((g) => ({ ...g, items: g.items.filter((i) => !ADVANCED_ONLY_ROUTES.includes(i.to)) }))
        .filter((g) => g.items.length > 0)
    : groups;

  useEffect(() => { setOpen(false); }, [pathname]);

  const active = (to: string) => pathname === to || (to !== "/" && pathname.startsWith(`${to}/`));
  const current = allItems.find((i) => active(i.to));
  const currentGroup = visibleGroups.find((g) => g.items.some((i) => active(i.to)));
  const pageLabel = pathname === "/wallet-tracks" ? "Wallet ledger" : pathname === "/update" ? "Updates" : current?.label ?? "Overview";
  // Screen-reader route announcer: navigations are client-side, so update a
  // polite live region whenever the page label changes.
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => { setAnnouncement(pageLabel); }, [pageLabel]);

  const [term, setTerm] = useState("");
  const [prefix, setPrefix] = useState("");
  useEffect(() => {
    if (!palette.open) {
      setTerm("");
      setPrefix("");
      return;
    }
    const timer = setTimeout(() => setPrefix(term.trim().toLowerCase()), 220);
    return () => clearTimeout(timer);
  }, [term, palette.open]);
  const { data: paletteAccounts = [] } = useQuery({
    queryKey: ["account-search", prefix],
    queryFn: () => api.accounts.search(prefix),
    enabled: palette.open,
    staleTime: 0,
    gcTime: 30_000,
    retry: false,
  });
  const { data: paletteNodes = [] } = useQuery({
    queryKey: ["palette-nodes"],
    queryFn: async () => listNodes(),
    enabled: palette.open,
    staleTime: 15_000,
  });
  const [recentPalette, setRecentPalette] = useState<RecentPaletteEntry[]>(() => readRecentPalette());
  const rememberPaletteItem = (item: PaletteItem) => {
    if (!item.recentKind) return;
    const id = item.recentId ?? item.to ?? item.id ?? "";
    if (!id) return;
    const entry: RecentPaletteEntry = { kind: item.recentKind, id, label: item.label, hint: item.hint };
    setRecentPalette((prev) => {
      const next = [entry, ...prev.filter((e) => !(e.kind === entry.kind && e.id === entry.id))].slice(0, 6);
      try { localStorage.setItem(RECENT_PALETTE_KEY, JSON.stringify(next)); } catch { /* quota */ }
      return next;
    });
  };
  const telegramLookup = /^\d{5,}$/.test(prefix);
  const { data: paletteUsers = [] } = useQuery<Record<string, unknown>[]>({
    queryKey: ["palette-users", prefix],
    queryFn: () => api.users.list(prefix, 6) as Promise<Record<string, unknown>[]>,
    enabled: palette.open && telegramLookup,
    staleTime: 15_000,
    retry: false,
  });
  const ipMatches = useMemo(() => {
    if (!prefix || !/[.:]/.test(prefix)) return [];
    return (tickerConnections.data ?? [])
      .filter((c) => (c.ip || "").toLowerCase().includes(prefix))
      .slice(0, 6);
  }, [prefix, tickerConnections.data]);
  async function copyAccountLink(account: { id: string; username?: string }) {
    try {
      const { url } = await api.accounts.subscriptionUrl(account.id);
      if (!url) throw new Error("No subscription URL");
      await navigator.clipboard.writeText(url);
      toast.success(`Subscription link copied${account.username ? ` · ${account.username}` : ""}`, { important: true });
    } catch {
      toast.error("Couldn't copy the subscription link");
    }
  }

  const paletteGroups = useMemo<PaletteGroup[]>(() => {
    const actions: PaletteGroup = {
      label: t("Actions"),
      items: [
        {
          id: "new-account",
          label: t("New account"),
          icon: UserPlus,
          hint: "SSH",
          keywords: "create add user account ssh",
          onSelect: () => navigate({ to: "/accounts", search: { create: "ssh" } }),
        },
        {
          id: "new-xray-account",
          label: t("New Xray account"),
          icon: UserPlus,
          hint: "VLESS",
          keywords: "create add user account xray vless vmess trojan",
          onSelect: () => navigate({ to: "/accounts", search: { create: "xray" } }),
        },
        {
          id: "create-plan",
          label: t("Create plan"),
          icon: Package,
          hint: "Plans",
          keywords: "create add new plan pricing tariff",
          onSelect: () => navigate({ to: "/plans", search: { new: "1" } }),
        },
        {
          id: "filter-trials",
          label: t("Trial accounts"),
          icon: Users,
          hint: "/accounts?view=trials",
          keywords: "trials filtered view account list",
          onSelect: () => navigate({ to: "/accounts", search: { view: "trials" } }),
        },
        {
          id: "filter-payments",
          label: t("Pending payments"),
          icon: CreditCard,
          hint: "/payments",
          keywords: "pending review payments orders filtered view",
          onSelect: () => navigate({ to: "/payments", search: { status: "pending" } }),
        },
        {
          id: "copy-link",
          label: paletteAccounts[0]
            ? t("Copy subscription link") + " - " + (paletteAccounts[0].username || paletteAccounts[0].id)
            : t("Copy subscription link"),
          icon: Link2,
          hint: paletteAccounts[0]?.protocol ?? "search an account first",
          keywords: "subscription url clipboard copy link account",
          onSelect: () => {
            const first = paletteAccounts[0];
            if (!first) {
              navigate({ to: "/accounts" });
              return;
            }
            void copyAccountLink(first);
          },
        },
        {
          id: "restart-xray",
          label: t("Restart panel Xray service"),
          icon: RotateCcw,
          hint: "service",
          keywords: "restart service xray panel core",
          onSelect: () => {
            void toast.promise(api.system.restartService("xray"), {
              loading: "Restarting panel Xray...",
              success: "Panel Xray restarted",
              error: "Could not restart panel Xray",
            });
          },
        },
        {
          id: "toggle-theme",
          label: prefs.theme === "dark" ? t("Switch to light theme") : t("Switch to dark theme"),
          icon: prefs.theme === "dark" ? Sun : Moon,
          keywords: "appearance theme dark light color",
          onSelect: toggleTheme,
        },
        {
          id: "toggle-density",
          label: prefs.density === "compact" ? "Use comfortable density" : "Use compact density",
          icon: prefs.density === "compact" ? Rows4 : Rows3,
          keywords: "density spacing comfortable compact rows table",
          onSelect: toggleDensity,
        },
        {
          id: "shortcuts",
          label: t("Keyboard shortcuts"),
          icon: Keyboard,
          shortcut: "?",
          keywords: "help keys shortcuts hotkeys",
          onSelect: () => setShortcutsOpen(true),
        },
      ],
    };

    const out: PaletteGroup[] = [actions];

    if (!prefix && recentPalette.length) {
      out.push({
        label: t("Recent"),
        items: recentPalette.map((entry) => {
          if (entry.kind === "page") {
            const found = allItems.find((i) => i.to === entry.id);
            return {
              id: "recent:page:" + entry.id,
              label: t(found?.label ?? entry.label),
              icon: found?.icon ?? LayoutDashboard,
              hint: entry.id,
              keywords: "recent history last used",
              onSelect: () => navigate({ to: entry.id }),
            } satisfies PaletteItem;
          }
          if (entry.kind === "account") {
            return {
              id: "recent:account:" + entry.id,
              label: entry.label,
              icon: Users,
              hint: entry.hint,
              keywords: "recent history account",
              onSelect: () => navigate({ to: "/accounts/$id", params: { id: entry.id } }),
            } satisfies PaletteItem;
          }
          return {
            id: "recent:node:" + entry.id,
            label: entry.label,
            icon: Server,
            hint: entry.hint,
            keywords: "recent history server node",
            onSelect: () => navigate({ to: "/nodes/$id", params: { id: entry.id } }),
          } satisfies PaletteItem;
        }),
      });
    }

    for (const g of visibleGroups) {
      out.push({
        label: t(g.label === "Overview" ? "Workspace" : g.label),
        items: g.items.map((i) => ({
          id: "page:" + i.to,
          label: t(i.label),
          icon: i.icon,
          hint: i.to,
          keywords: g.label + " " + i.label + " go to page",
          recentKind: "page" as const,
          recentId: i.to,
          onSelect: () => navigate({ to: i.to }),
        })),
      });
    }

    if (paletteAccounts.length) {
      out.push({
        label: prefix ? t("Matching accounts") : t("Recent accounts"),
        items: paletteAccounts.map((a) => ({
          id: a.id,
          to: "/accounts/$id",
          label: a.username || a.id,
          icon: Users,
          hint: a.protocol + " - " + a.status,
          keywords: "account " + a.id + " " + a.username + " " + a.protocol,
          recentKind: "account" as const,
          recentId: a.id,
          onSelect: () => navigate({ to: "/accounts/$id", params: { id: a.id } }),
        })),
      });
    }
    if (ipMatches.length) {
      out.push({
        label: "Matching sessions",
        items: ipMatches.map((c) => ({
          id: "ip:" + c.id,
          label: c.username || c.ip,
          icon: Activity,
          hint: c.ip + " - " + c.protocol,
          keywords: "ip session " + c.ip + " " + (c.accountId ?? ""),
          onSelect: () => {
            if (c.accountId) navigate({ to: "/accounts/$id", params: { id: c.accountId } });
            else navigate({ to: "/connections" });
          },
        })),
      });
    }
    if (paletteUsers.length) {
      out.push({
        label: t("Bot clients"),
        items: paletteUsers.map((u, index) => {
          const tgId = String(u.telegramId ?? u.telegram_id ?? u.id ?? "");
          const name = String(u.telegramName ?? u.telegram_name ?? u.username ?? tgId);
          return {
            id: "tg:" + tgId + ":" + index,
            label: name,
            icon: Bot,
            hint: "Telegram " + tgId,
            keywords: "telegram bot client user " + tgId + " " + name,
            onSelect: () => navigate({ to: "/users", search: { tg: tgId } }),
          } satisfies PaletteItem;
        }),
      });
    }
    if (paletteNodes.length) {
      const matching = paletteNodes
        .filter((n) => !prefix || [n.id, n.tag, n.country, n.ip, n.panelDomain].some((v) => v?.toLowerCase().includes(prefix)))
        .slice(0, 40);
      if (matching.length) {
        out.push({
          label: t("Servers"),
          items: matching.map((n) => ({
            id: n.id,
            to: "/nodes/$id",
            label: n.tag || n.id,
            icon: Server,
            hint: [n.ip, n.country].filter(Boolean).join(" - ") || n.panelDomain || n.id,
            keywords: "server node " + n.id + " " + n.tag + " " + n.ip + " " + n.country + " " + n.panelDomain,
            recentKind: "node" as const,
            recentId: n.id,
            onSelect: () => navigate({ to: "/nodes/$id", params: { id: n.id } }),
          })),
        });
      }
    }
    return out;
  }, [visibleGroups, paletteAccounts, paletteNodes, paletteUsers, ipMatches, recentPalette, navigate, prefix, prefs.theme, prefs.density, t]);

  // Global shortcut sheet (`?`) and navigation sequences (`g` then `o/a/s/p/l`).
  useEffect(() => {
    let pendingG = false;
    let lastG = 0;
    const isTyping = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName?.toLowerCase();
      return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable;
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTyping(event.target) || palette.open || shortcutsOpen) return;
      if (event.key === "?") {
        event.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      if (event.key === "/") {
        event.preventDefault();
        palette.setOpen(true);
        return;
      }
      const key = event.key.toLowerCase();
      if (pendingG && Date.now() - lastG < 900) {
        pendingG = false;
        const target: Record<string, string> = {
          o: "/",
          a: "/accounts",
          s: "/nodes",
          p: "/payments",
          l: "/logs",
        };
        const to = target[key];
        if (to) {
          event.preventDefault();
          navigate({ to });
        }
        return;
      }
      if (key === "g") {
        pendingG = true;
        lastG = Date.now();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, palette, shortcutsOpen]);

  return (
    <div className="app-canvas relative min-h-screen text-foreground selection:bg-primary/20 selection:text-foreground">
      <div aria-live="polite" aria-atomic="true" className="sr-only">{announcement}</div>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:border focus:border-border focus:bg-card focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-ring"
      >
        Skip to content
      </a>
      <RouteProgress />
      <CommandPalette onSearch={setTerm} onItemSelect={rememberPaletteItem} groups={paletteGroups} open={palette.open} onOpenChange={palette.setOpen} />
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} shortcut={shortcut} />

      {/* Sidebar */}
      <aside
        id="app-sidebar"
        aria-hidden={!desktopNav && !open}
        inert={!desktopNav && !open}
        className={cn(
          "fixed inset-y-0 z-40 flex flex-col bg-sidebar transition-[width,transform]",
          dir === "rtl" ? "right-0 border-l" : "left-0 border-r",
          collapsed ? "lg:w-[64px] w-[244px]" : "w-[244px]",
          " border-sidebar-border/70 text-sidebar-foreground transition-transform duration-250 ease-in-out lg:translate-x-0",
          open ? "translate-x-0 elev-float" : dir === "rtl" ? "translate-x-full" : "-translate-x-full",
        )}
      >
        {/* Brand */}
        <div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-sidebar-border px-4">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-sidebar-border bg-[#07070d]">
            <img src={brand.logoUrl} alt="" className="h-full w-full object-contain p-1" />
          </div>
          <div className={cn("min-w-0 leading-tight", collapsed && "lg:hidden")}>
            <div className="truncate font-display text-subtitle font-semibold tracking-tight text-foreground">{brand.name}</div>
            <div className="truncate text-caption text-muted-foreground">{t("Operator console")}</div>
          </div>
          <Button
            ref={closeNavRef}
            variant="ghost"
            size="icon-sm"
            className="ml-auto shrink-0 text-muted-foreground hover:text-foreground lg:hidden"
            onClick={() => setOpen(false)}
            aria-label={t("Close navigation")}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Navigation — flat sections, no accordion */}
        <nav aria-label={t("Main navigation")} className="sidebar-nav flex-1 space-y-3 overflow-y-auto px-3 pb-7 pt-4">
          {visibleGroups.map((g) => (
            <div key={g.label} className="space-y-1">
              <div className={cn("px-2.5 pb-1.5 text-caption font-medium text-muted-foreground/80", collapsed && "lg:hidden")}>{t(g.label === "Overview" ? "Workspace" : g.label)}</div>
              <div className="flex flex-col gap-0.5">
                {g.items.map((item) => {
                  const isActive = active(item.to);
                  return (
                    <Link
                      key={item.to}
                      to={item.to}
                      onClick={() => setOpen(false)}
                      aria-current={isActive ? "page" : undefined}
                      aria-label={collapsed ? item.label : undefined}
                      title={collapsed ? item.label : undefined}
                      className={cn(
                        "group relative flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-body-sm leading-5 transition-all duration-150",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
                        collapsed && "lg:justify-center lg:px-0",
                        isActive
                          ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                          : "text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
                      )}
                    >
                      {isActive && (
                        <span aria-hidden className="absolute left-0 top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-r-full bg-primary" />
                      )}
                      <item.icon className={cn(
                        "h-4 w-4 shrink-0 transition-colors",
                        isActive ? "text-primary" : "text-muted-foreground group-hover:text-foreground",
                      )} />
                      <span className={cn("flex-1 truncate", collapsed && "lg:hidden")}>{t(item.label)}</span>
                      {item.to === "/alerts" && unread > 0 && (
                        <Badge className={cn(collapsed && "lg:hidden")} variant="destructive" size="xs">{unread > 99 ? "99+" : unread}</Badge>
                      )}
                      {item.to === "/support" && unreadSupport > 0 && (
                        <Badge className={cn(collapsed && "lg:hidden")} size="xs" variant="secondary" aria-label={`${unreadSupport} unread conversations`}>{unreadSupport}</Badge>
                      )}
                      {item.to === "/payments" && pendingCount > 0 && (
                        <Badge className={cn(collapsed && "lg:hidden")} variant="warning" size="xs">{pendingCount > 99 ? "99+" : pendingCount}</Badge>
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {/* User */}
        <div className="shrink-0 border-t border-sidebar-border/70 px-3 py-3">
          <div className={cn("flex items-center gap-2.5 rounded-lg border border-sidebar-border bg-sidebar-accent/30 p-2", collapsed && "lg:flex-col lg:border-transparent lg:bg-transparent lg:p-0")}>
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-xs font-semibold text-primary">
              {(me?.username ?? "A").slice(0, 1).toUpperCase()}
            </div>
            <div className={cn("min-w-0 flex-1", collapsed && "lg:hidden")}>
              <div className="truncate text-body-sm font-medium leading-tight text-foreground">{me?.username ?? "guest"}</div>
              <div className="stat-label truncate">{t("Administrator")}</div>
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => logout.mutate()}
              className="h-7 w-7 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              aria-label={t("Log out")}
            >
              <LogOut className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </aside>

      {open && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-30 bg-background/60 backdrop-blur-xs lg:hidden animate-in fade-in-0 duration-200"
          onClick={() => setOpen(false)}
        />
      )}

      {/* Main */}
      <div inert={open} className={cn("transition-[padding]", dir === "rtl" ? (collapsed ? "lg:pr-[64px]" : "lg:pr-[244px]") : collapsed ? "lg:pl-[64px]" : "lg:pl-[244px]")}>
        {/* Header */}
        <header className="console-bar sticky top-0 z-20">
          <div className="flex h-14 items-center gap-2 px-3 sm:gap-3 sm:px-6 lg:px-8">
            <Button ref={menuButtonRef} variant="ghost" size="icon" className="lg:hidden h-8 w-8" aria-label={t("Open navigation")} aria-expanded={open} aria-controls="app-sidebar" onClick={() => setOpen(true)}>
              <Menu className="h-4 w-4" />
            </Button>

            <Button variant="ghost" size="icon" className="hidden lg:inline-flex h-8 w-8" onClick={toggleCollapsed} aria-label={collapsed ? t("Expand sidebar") : t("Collapse sidebar")}>
              {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
            </Button>
            {/* Breadcrumb */}
            <div className="hidden min-w-0 items-center gap-2 sm:flex">
              {currentGroup && currentGroup.label !== pageLabel && (
                <>
                  <span className="shrink-0 stat-label text-micro text-muted-foreground/80">{currentGroup.label}</span>
                  <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground/40" />
                </>
              )}
              <span className="truncate font-display text-body font-semibold tracking-tight text-foreground">{t(pageLabel)}</span>
            </div>
            <div className="sm:hidden truncate font-display text-sm font-semibold">{t(pageLabel)}</div>

            {/* Actions */}
            <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => palette.setOpen(true)}
                className="h-8 w-8 justify-center gap-2 rounded-md border-border bg-card/60 px-0 text-meta font-normal text-muted-foreground hover:border-border hover:bg-card hover:text-foreground sm:w-[190px] sm:justify-start sm:px-3 md:w-[248px]"
                aria-label={t("Open command palette")}
              >
                <Search className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden truncate sm:inline">{t("Search console")}</span>
                <kbd className="mono ml-auto hidden shrink-0 rounded border border-border bg-muted/50 px-1.5 text-micro font-medium leading-4 text-muted-foreground md:inline">
                  {shortcut}
                </kbd>
              </Button>
              <Link
                to="/connections"
                className="hidden h-8 items-center gap-2 rounded-md border border-border/60 bg-card/50 px-2.5 text-meta text-muted-foreground transition-colors hover:border-border hover:bg-card hover:text-foreground xl:inline-flex"
                title={`${t("Live fleet throughput")} · ${ticker.sessions} ${t("sessions")}`}
              >
                <Server className="h-3.5 w-3.5 shrink-0" />
                <span className="tabular-nums">{ticker.online}/{ticker.total}</span>
                <span aria-hidden className="h-4 w-px bg-border" />
                <span className="inline-flex items-center gap-1 tabular-nums">
                  <ArrowDown className="h-3 w-3 text-primary" />{fmtTickerBps(ticker.down)}
                  <ArrowUp className="ml-1 h-3 w-3 text-info" />{fmtTickerBps(ticker.up)}
                </span>
              </Link>
              {canInstall && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="hidden h-8 w-8 text-muted-foreground hover:text-foreground sm:inline-flex"
                  onClick={() => void install().then((outcome) => {
                    if (outcome === "accepted") toast.success(t("App installed"), { important: true });
                  })}
                  aria-label={t("Install app")}
                  title={t("Install app")}
                >
                  <Download className="h-4 w-4" />
                </Button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="h-8 w-8 text-muted-foreground hover:text-foreground"
                    aria-label={t("Language")}
                    title={t("Language")}
                  >
                    <Globe2 className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-44">
                  <DropdownMenuLabel className="text-caption text-muted-foreground">{t("Language")}</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {LANGUAGES.map((l) => (
                    <DropdownMenuItem key={l.code} onSelect={() => setLang(l.code)} className="gap-2">
                      <span className="flex-1">{l.native}</span>
                      {lang === l.code && <Check className="h-3.5 w-3.5 text-primary" />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                variant="ghost"
                size="icon-sm"
                className="h-8 w-8 text-muted-foreground hover:text-foreground"
                onClick={toggleTheme}
                aria-label={prefs.theme === "dark" ? t("Switch to light theme") : t("Switch to dark theme")}
                title={prefs.theme === "dark" ? t("Light theme") : t("Dark theme")}
              >
                {prefs.theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                className="hidden h-8 w-8 text-muted-foreground hover:text-foreground md:inline-flex"
                onClick={toggleDensity}
                aria-label={prefs.density === "compact" ? "Use comfortable density" : "Use compact density"}
                title={prefs.density === "compact" ? "Comfortable density" : "Compact density"}
              >
                {prefs.density === "compact" ? <Rows4 className="h-4 w-4" /> : <Rows3 className="h-4 w-4" />}
              </Button>
              <span aria-hidden className="mx-0.5 hidden h-5 w-px bg-border sm:block" />
              <span className="hidden items-center gap-1.5 px-2 text-xs text-muted-foreground md:inline-flex" title="Live event stream">
                <span className={cn("size-1.5 rounded-full", supportFeed.connected ? "bg-success" : "bg-warning")} />
                {supportFeed.connected ? t("Live") : t("Polling")}
              </span>
              <NotificationInbox alerts={openAlerts} support={unreadSupport} payments={pendingCount}
                failed={alertQuery.isError || inbox.isError || (!isBasic && pending.isError)}
                loading={alertQuery.isFetching || inbox.isFetching || pending.isFetching}
                retry={() => { void alertQuery.refetch(); void inbox.refetch(); if (!isBasic) void pending.refetch(); }} />
              <BuildInfoDialog />
            </div>
          </div>
        </header>

        {/* Canvas */}
        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto w-full max-w-[1600px] scroll-mt-20 p-4 pb-24 transition-opacity duration-150 focus:outline-none sm:p-6 sm:pb-24 lg:p-8"
        >
          {!online && (
            <div role="status" className="mb-4 flex items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
              <WifiOff className="h-3.5 w-3.5 shrink-0" />
              {t("You are offline — showing the last loaded data. Actions will resume when the connection returns.")}
            </div>
          )}
          {stateReady ? (
            <div key={pathname} className="animate-rise">
              {children}
            </div>
          ) : <PageSkeleton />}
        </main>

        {/* Mobile bottom navigation */}
        <nav
          aria-label={t("Primary")}
          data-mobile-nav
          className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-border bg-sidebar/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden"
        >
          {[
            { to: "/", label: t("Overview"), icon: LayoutDashboard },
            { to: "/accounts", label: t("Accounts"), icon: Users },
            { to: "/nodes", label: t("Servers"), icon: Server },
            { to: "/payments", label: t("Payments"), icon: CreditCard },
          ].map((item) => {
            const isActive = active(item.to);
            return (
              <Link
                key={item.to}
                to={item.to}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "flex flex-col items-center gap-1 py-2.5 text-micro font-medium",
                  isActive ? "text-primary" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <item.icon className="h-4 w-4" />
                {item.label}
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="flex flex-col items-center gap-1 py-2.5 text-micro font-medium text-muted-foreground hover:text-foreground"
            aria-label={t("Open all navigation")}
          >
            <Menu className="h-4 w-4" />
            {t("More")}
          </button>
        </nav>
      </div>
    </div>
  );
}

const SHORTCUT_PAGES: { keys: string; label: string; to: string }[] = [
  { keys: "G then O", label: "Overview", to: "/" },
  { keys: "G then A", label: "Accounts", to: "/accounts" },
  { keys: "G then S", label: "Servers", to: "/nodes" },
  { keys: "G then P", label: "Payments", to: "/payments" },
  { keys: "G then L", label: "Activity logs", to: "/logs" },
];

function ShortcutsDialog({
  open,
  onOpenChange,
  shortcut,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shortcut: string;
}) {
  const Row = ({ keys, children }: { keys: string[]; children: ReactNode }) => (
    <div className="flex items-center justify-between gap-4 py-2">
      <span className="text-sm text-muted-foreground">{children}</span>
      <span className="flex shrink-0 items-center gap-1">
        {keys.map((k) => (
          <kbd key={k} className="mono rounded border border-border bg-muted/50 px-1.5 py-0.5 text-caption font-medium text-foreground">
            {k}
          </kbd>
        ))}
      </span>
    </div>
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Keyboard className="h-4 w-4 text-muted-foreground" /> Keyboard shortcuts</DialogTitle>
          <DialogDescription>Move around the console without leaving the keyboard.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-5 sm:grid-cols-2">
          <section>
            <h3 className="stat-label mb-1">General</h3>
            <div className="divide-y divide-border">
              <Row keys={[shortcut]}>Command palette</Row>
              <Row keys={["/"]}>Search pages and actions</Row>
              <Row keys={["?"]}>Keyboard shortcuts</Row>
              <Row keys={["Esc"]}>Close dialog or palette</Row>
            </div>
          </section>
          <section>
            <h3 className="stat-label mb-1">Go to</h3>
            <div className="divide-y divide-border">
              {SHORTCUT_PAGES.map((item) => (
                <Row key={item.to} keys={item.keys.split(" then ")}>{item.label}</Row>
              ))}
            </div>
          </section>
        </div>
        <p className="text-xs text-muted-foreground">
          Shortcuts pause while typing in an input. On Windows and Linux use Ctrl; on macOS use ⌘.
        </p>
      </DialogContent>
    </Dialog>
  );
}
