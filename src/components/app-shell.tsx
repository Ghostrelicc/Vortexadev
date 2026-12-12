import { Link, useRouterState, useNavigate } from "@tanstack/react-router";
import {
  LayoutDashboard, Users, ScrollText, Settings, LogOut, Menu, ChevronRight,
  CreditCard, Package, Bot, Activity, Cloud, HardDrive, BellRing, Search,
  Wallet, FileText, ShieldCheck, ShieldOff, Route as RouteIcon, Share2,
  MessageCircle, TicketPercent, Ticket, Network, Globe2,
  Compass, UserCog, Receipt, Server, Wrench, Building2, PanelLeftClose, PanelLeftOpen,
  Layers, Radio, ShoppingBag, X,
} from "lucide-react";

import { clearSessionCache } from "@/lib/session";
import { BuildInfoDialog } from "@/components/build-info-dialog";
import { BrandLinks } from "@/components/brand-links";
import { RouteProgress } from "@/components/route-progress";
import { PageSkeleton } from "@/components/page-skeleton";
import { CommandPalette, useCommandPalette, type PaletteGroup } from "@/components/command-palette";
import { listNodes } from "@/lib/nodes-store";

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
import { startPresenceSync } from "@/lib/user-presence-store";

import {
  startPanelMirror, flushPanelMirror, isPanelMirrorHydrated,
  PANEL_MIRROR_HYDRATED, PANEL_MIRROR_SYNCED,
} from "@/lib/panel-mirror";
import { hasWarmPanelState } from "@/lib/panel-storage";
import { toast } from "sonner";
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

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => { setCollapsed(localStorage.getItem("shell:collapsed") === "1"); }, []);
  const toggleCollapsed = () => setCollapsed((c) => { localStorage.setItem("shell:collapsed", c ? "0" : "1"); return !c; });
  const palette = useCommandPalette();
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
  const { data: alerts } = useQuery({ queryKey: ["alerts"], queryFn: () => api.alerts.list(), refetchInterval: 60000 });
  const unread = (alerts ?? []).filter((a) => !a.acknowledged).length;
  const supportFeed = useRealtime(["support.changed"], () => {
    void qc.invalidateQueries({ queryKey: ["support"] });
  });
  const { data: supportInbox } = useQuery({
    queryKey: ["support", "threads"], queryFn: () => api.support.threads(),
    refetchInterval: supportFeed.connected ? 30_000 : 5000,
  });
  const unreadSupport = supportInbox?.threads.filter((thread) => thread.unread > 0).length ?? 0;
  useEffect(() => {
    if (supportFeed.connected) void qc.invalidateQueries({ queryKey: ["support"] });
  }, [qc, supportFeed.connected]);
  const { data: pendingPayments } = useQuery({ queryKey: ["payments", "pending"], queryFn: () => api.payments.list("pending"), refetchInterval: 10_000 });
  const pendingCount = (pendingPayments ?? []).length;
  const previousPending = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!pendingPayments) return;
    const ids = new Set(pendingPayments.map((payment) => payment.id));
    if (previousPending.current) {
      const incoming = pendingPayments.filter((payment) => !previousPending.current?.has(payment.id));
      if (incoming.length) toast.info(incoming.length === 1 ? "New payment proof to review" : `${incoming.length} new payments to review`, {
        action: { label: "Review", onClick: () => void navigate({ to: "/payments" }) },
      });
    }
    previousPending.current = ids;
  }, [navigate, pendingPayments]);

  const logout = useMutation({
    onError: (e: Error) => toast.error(e?.message || "Action failed"),
    mutationFn: async () => {
      try { await api.auth.logout(); } finally { clearSessionCache(); }
    },
    onSuccess: async () => {
      await qc.cancelQueries();
      qc.clear();
      clearSessionCache();
      toast.success("Signed out");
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

  // The palette is also the fast path to a specific account or node. Load each
  // list only when it is opened (accounts are already cached from login).
  const { data: paletteAccounts = [] } = useQuery({
    queryKey: ["accounts"],
    queryFn: () => api.accounts.list(),
    enabled: palette.open,
    staleTime: 60_000,
  });
  const { data: paletteNodes = [] } = useQuery({
    queryKey: ["palette-nodes"],
    queryFn: async () => listNodes(),
    enabled: palette.open,
    staleTime: 15_000,
  });
  const paletteGroups = useMemo<PaletteGroup[]>(() => {
    const out: PaletteGroup[] = [...visibleGroups];
    if (paletteAccounts.length) {
      out.push({
        label: "Accounts",
        items: paletteAccounts.slice(0, 80).map((a) => ({
          to: "/accounts/$id",
          label: a.username || a.id,
          icon: Users,
          hint: `${a.protocol} · ${a.status}`,
          onSelect: () => navigate({ to: "/accounts/$id", params: { id: a.id } }),
        })),
      });
    }
    if (paletteNodes.length) {
      out.push({
        label: "Nodes",
        items: paletteNodes.slice(0, 40).map((n) => ({
          to: "/nodes/$id",
          label: n.id,
          icon: Server,
          hint: n.country || n.ip || n.panelDomain || "",
          onSelect: () => navigate({ to: "/nodes/$id", params: { id: n.id } }),
        })),
      });
    }
    return out;
  }, [visibleGroups, paletteAccounts, paletteNodes, navigate]);

  return (
    <div className="app-canvas relative min-h-screen text-foreground selection:bg-primary/20 selection:text-foreground">
      <div aria-hidden className="pointer-events-none absolute inset-0 grid-lines opacity-60" />
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:border focus:border-border focus:bg-card focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-ring"
      >
        Skip to content
      </a>
      <RouteProgress />
      <CommandPalette groups={paletteGroups} open={palette.open} onOpenChange={palette.setOpen} />

      {/* Sidebar */}
      <aside
        id="app-sidebar"
        aria-hidden={!desktopNav && !open}
        inert={!desktopNav && !open}
        className={cn(
          "fixed inset-y-0 left-0 z-40 flex flex-col bg-sidebar/95 backdrop-blur-2xl transition-[width,transform]",
          collapsed ? "lg:w-[64px] w-[244px]" : "w-[244px]",
          " border-r border-sidebar-border/70 text-sidebar-foreground transition-transform duration-250 ease-in-out lg:translate-x-0",
          open ? "translate-x-0 elev-float" : "-translate-x-full",
        )}
      >
        {/* Brand */}
        <div className="flex h-16 shrink-0 items-center gap-3 px-5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-md bg-black ring-1 ring-sidebar-border">
            <img src={brand.logoUrl} alt="" className="h-full w-full object-contain p-1.5" />
          </div>
          <div className={cn("min-w-0 leading-tight", collapsed && "lg:hidden")}>
            <div className="truncate font-display text-[15px] font-semibold tracking-tight text-foreground">{brand.name}</div>
            <div className="stat-label mt-0.5 truncate text-[9px] tracking-[0.14em] text-muted-foreground/70">Operator console</div>
          </div>
          <Button
            ref={closeNavRef}
            variant="ghost"
            size="icon-sm"
            className="ml-auto shrink-0 text-muted-foreground hover:text-foreground lg:hidden"
            onClick={() => setOpen(false)}
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Navigation — flat sections, no accordion */}
        <nav aria-label="Main navigation" className="flex-1 space-y-6 overflow-y-auto px-3 pb-5 pt-1 scrollbar-thin">
          {visibleGroups.map((g) => (
            <div key={g.label} className="space-y-1">
              <div className={cn("px-2.5 pb-1 stat-label", collapsed && "lg:hidden")}>{g.label}</div>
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
                        "group relative flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] transition-all duration-150",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
                        collapsed && "lg:justify-center lg:px-0",
                        isActive
                          ? "bg-primary/12 font-medium text-foreground ring-1 ring-inset ring-primary/20 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
                          : "text-sidebar-foreground/75 hover:bg-sidebar-accent/50 hover:text-foreground",
                      )}
                    >
                      {isActive && (
                        <span aria-hidden className="absolute left-0 top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-r-full gradient-primary" />
                      )}
                      <item.icon className={cn(
                        "h-4 w-4 shrink-0 transition-colors",
                        isActive ? "text-primary" : "text-muted-foreground group-hover:text-foreground",
                      )} />
                      <span className={cn("flex-1 truncate", collapsed && "lg:hidden")}>{item.label}</span>
                      {item.to === "/alerts" && unread > 0 && (
                        <Badge className={cn(collapsed && "lg:hidden")} variant="destructive" size="xs">{unread > 99 ? "99+" : unread}</Badge>
                      )}
                      {item.to === "/support" && unreadSupport > 0 && (
                        <Badge variant="secondary" aria-label={`${unreadSupport} unread conversations`}>{unreadSupport}</Badge>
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
        <div className="shrink-0 px-3 py-3">
          <div className={cn("flex items-center gap-2.5 rounded-xl border border-sidebar-border/60 bg-sidebar-accent/20 p-2", collapsed && "lg:flex-col lg:border-transparent lg:bg-transparent lg:p-0")}>
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary text-xs font-semibold ring-1 ring-inset ring-primary/20">
              {(me?.username ?? "A").slice(0, 1).toUpperCase()}
            </div>
            <div className={cn("min-w-0 flex-1", collapsed && "lg:hidden")}>
              <div className="truncate text-[13px] font-medium leading-tight text-foreground">{me?.username ?? "guest"}</div>
              <div className="stat-label truncate">Administrator</div>
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => logout.mutate()}
              className="h-7 w-7 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              aria-label="Log out"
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
      <div className={cn("transition-[padding]", collapsed ? "lg:pl-[64px]" : "lg:pl-[244px]")}>
        {/* Header */}
        <header className="sticky top-0 z-20 border-b border-border glass-strong">
          <div className="flex h-14 items-center gap-3 px-4 sm:px-6 lg:px-8">
            <Button ref={menuButtonRef} variant="ghost" size="icon" className="lg:hidden h-8 w-8" aria-label="Open navigation" aria-expanded={open} aria-controls="app-sidebar" onClick={() => setOpen(true)}>
              <Menu className="h-4 w-4" />
            </Button>

            <Button variant="ghost" size="icon" className="hidden lg:inline-flex h-8 w-8" onClick={toggleCollapsed} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
              {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
            </Button>
            {/* Breadcrumb */}
            <div className="hidden min-w-0 items-center gap-2 sm:flex">
              {currentGroup && (
                <>
                  <span className="shrink-0 stat-label text-[10px] text-muted-foreground/80">{currentGroup.label}</span>
                  <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground/40" />
                </>
              )}
              <span className="truncate font-display text-[14px] font-semibold tracking-tight text-foreground">{pageLabel}</span>
            </div>
            <div className="sm:hidden truncate font-display text-sm font-semibold">{pageLabel}</div>

            {/* Actions */}
            <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => palette.setOpen(true)}
                className="h-9 w-9 justify-center gap-2 rounded-lg border-border/70 bg-card/40 px-0 text-[12.5px] font-normal text-muted-foreground hover:bg-card/70 hover:text-foreground sm:w-[240px] sm:justify-start sm:px-3 md:w-[300px]"
                aria-label="Open command palette"
              >
                <Search className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden truncate sm:inline">Search or jump to…</span>
                <kbd className="mono ml-auto hidden shrink-0 rounded border border-border/60 bg-muted/40 px-1.5 text-[10px] font-medium leading-4 text-muted-foreground/80 md:inline">
                  {shortcut}
                </kbd>
              </Button>
              <span aria-hidden className="mx-0.5 hidden h-5 w-px bg-border sm:block" />
              <Button asChild variant="ghost" size="icon" className="relative h-8 w-8" aria-label="Alerts">
                <Link to="/alerts">
                  <BellRing className="h-4 w-4" />
                  {unread > 0 && <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-destructive" />}
                </Link>
              </Button>
              <BuildInfoDialog />
              <div className="hidden sm:block"><BrandLinks /></div>
            </div>
          </div>
        </header>

        {/* Canvas */}
        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto w-full max-w-[1600px] scroll-mt-20 p-5 transition-opacity duration-250 focus:outline-none sm:p-6 lg:p-8"
        >
          {stateReady ? (
            <div key={pathname} className="animate-rise">
              {children}
            </div>
          ) : <PageSkeleton />}
        </main>
      </div>
    </div>
  );
}
