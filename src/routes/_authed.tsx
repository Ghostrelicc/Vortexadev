import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { AppShell } from "@/components/app-shell";
import { PanelStatusOverlay } from "@/components/panel-status-overlay";
import { api, setPanelTimezone, setPanelCurrency } from "@/lib/api";
import { hasSession } from "@/lib/session";
import { installNetworkRecovery } from "@/lib/network-recovery";

function AuthedLayout() {
  const queryClient = useQueryClient();
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: () => api.settings.get() });

  // Joining/leaving a VPN on this computer leaves requests stuck on the old
  // route; reset them as soon as the browser reports the network change.
  useEffect(() => installNetworkRecovery(queryClient), [queryClient]);
  
  useEffect(() => {
    if (settings?.timezone) setPanelTimezone(settings.timezone);
  }, [settings?.timezone]);
  useEffect(() => {
    if (settings?.paymentCurrency) {
      setPanelCurrency(settings.paymentCurrency, settings.currencySymbol, settings.pkrPerUsd);
    }
  }, [settings?.paymentCurrency, settings?.currencySymbol, settings?.pkrPerUsd]);
  return (
    <>
      <PanelStatusOverlay />
      <AppShell>
        <Outlet />
      </AppShell>
    </>
  );
}

export const Route = createFileRoute("/_authed")({
  ssr: false,
  beforeLoad: async ({ preload }) => {
    if (typeof window === "undefined") return;
    // Never redirect while merely PRELOADING a link (defaultPreload: "intent").
    // A redirect thrown from a preload makes the router recursively preload
    // "/login" while the just-created "/_authed/*" matches are still being
    // cached; the original matches are then dropped and router.getMatch()
    // returns undefined mid-flight, which surfaces as
    // "TypeError: Cannot read properties of undefined (reading '_nonReactive')".
    // The real navigation still runs this check and redirects properly.
    if (preload) return;
    if (!(await hasSession())) throw redirect({ to: "/login" });
  },
  component: AuthedLayout,
});
