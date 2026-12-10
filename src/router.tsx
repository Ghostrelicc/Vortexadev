import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";
import { RouteError } from "./components/route-error";
import { PageSkeleton } from "./components/page-skeleton";
import { startPanelMirror } from "./lib/panel-mirror";
import { installApiPrefix } from "./lib/api-prefix";
import { hydrateQuerySnapshot, persistQuerySnapshot } from "./lib/query-snapshot";

// Panel state is server-owned. Swap `localStorage` for the server-backed store
// and start hydrating BEFORE any route module runs, so no store can read or
// write fleet state on the device first.
// The panel is served under /dash: rewrite absolute "/api/..." calls to
// "/dash/api/..." BEFORE any store or route module fires its first request.
if (typeof window !== "undefined") { installApiPrefix(); startPanelMirror(); }

export const getRouter = () => {
  // nginx can expose the panel under https://<host>/dash/. The browser shows
  // /dash/..., so the client router needs it as its basepath. SSR must use the
  // SAME basepath, otherwise hydration blows up with "Invariant failed" and the
  // page renders blank — src/server.ts publishes the per-request prefix (from
  // the X-Forwarded-Prefix header) on globalThis for exactly this reason.
  const serverPrefix =
    typeof window === "undefined"
      ? ((globalThis as any).__PANEL_BASEPATH_ALS?.getStore?.() as string | undefined)
      : undefined;
  
  const basepath =
    typeof window !== "undefined"
      ? window.location.pathname === "/dash" || window.location.pathname.startsWith("/dash/")
        ? "/dash"
        : undefined
      : serverPrefix || undefined;

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        // One endpoint = at most one network hit every 8s (enforced in
        // src/lib/api.ts). Anything inside that window is served from cache,
        // so screens paint instantly instead of waiting on the wire.
        staleTime: 8_000,
        gcTime: 10 * 60_000,
        retry: 1,
        retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 10_000),
        refetchOnMount: true,
        refetchOnReconnect: true,
        refetchOnWindowFocus: false,
        // Do not put every query in the whole panel on one global 8 s timer.
        // After visiting a few sections that timer created a synchronized
        // burst of unrelated API reads, so a navigation raced a backlog that
        // it did not create. Screens that genuinely need polling declare a
        // scoped interval themselves; live data arrives through the WebSocket
        // feed.
        refetchInterval: false,
        refetchIntervalInBackground: false,

        // No global "keep previous data": when a screen switched keys (account
        // A -> account B, 24h -> 7d) it painted the OLD subject's numbers as if
        // they were the new ones. Instant paint comes from the saved snapshot
        // and the login warm-up instead; list filters opt in per query.
        throwOnError: false,
      },
      mutations: {
        retry: 1,
        throwOnError: false,
      },
    },
  });

  // Paint the last known numbers immediately, then refresh them quietly in
  // the background so navigating between sections never rebuilds from empty.
  hydrateQuerySnapshot(queryClient);
  persistQuerySnapshot(queryClient);

  const router = createRouter({
    routeTree,
    basepath,
    context: { queryClient },
    scrollRestoration: true,
    // Prefetch every route's JS and DATA as soon as a link is hovered/focused, 
    // so clicking a sidebar item no longer waits on a network round-trip.
    defaultPreload: "intent",
    defaultPreloadStaleTime: 30_000,
    defaultPendingComponent: () => <PageSkeleton />,
    defaultPendingMs: 50,
    defaultPendingMinMs: 0,
    defaultErrorComponent: ({ error, reset }) => <RouteError error={error} reset={reset} />,
  });

  // TanStack Start's SSR handler calls `router.update({ basepath: ROUTER_BASEPATH })`
  // per request, where ROUTER_BASEPATH is `process.env.TSS_ROUTER_BASEPATH || "/"`.
  // That silently replaced the "/dash" basepath computed above, so behind nginx
  // the server matched "/dash/login" against basepath "/" and rendered the 404
  // shell, while the browser hydrated with "/dash" — the login page painted for
  // one frame and then went blank. Keep our basepath authoritative.
  if (basepath) {
    const update = router.update.bind(router);
    router.update = ((opts: Parameters<typeof update>[0]) =>
      update({ ...opts, basepath })) as typeof router.update;
  }


  // Hover/focus prefetching is best-effort. A preload that races a route match
  // already dehydrated by SSR can throw
  // `Cannot read properties of undefined (reading '_nonReactive')` from deep
  // inside the router's match loader — a crash in a purely speculative fetch
  // that then bubbles up as an unhandled rejection in the console. Swallow it:
  // the real navigation reloads the route normally.
  const preload = router.preloadRoute.bind(router);
  router.preloadRoute = (async (...args: Parameters<typeof preload>) => {
    try {
      return await preload(...args);
    } catch {
      return undefined;
    }
  }) as typeof router.preloadRoute;

  return router;
};


