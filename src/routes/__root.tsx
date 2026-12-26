import { BRAND_ICONS } from "@/lib/brand";
import type { ErrorComponentProps } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";
import { registerServiceWorker } from "../lib/register-sw";
import { installServerBackedStorage } from "../lib/panel-storage";
import {
  recoverFromStaleChunk,
  installChunkRecoveryListeners,
  clearChunkRecoveryFlag,
} from "../lib/chunk-recovery";

// Panel state is server-owned. Swap browser storage for the server-backed
// shim before any store module reads it.
if (typeof window !== "undefined") installServerBackedStorage();



function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="font-display text-7xl font-bold tracking-tight text-foreground">404</h1>
        <h2 className="mt-4 font-display text-xl font-semibold tracking-tight text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
    recoverFromStaleChunk(error);
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="font-display text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. You can try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { title: "ReignovaX VPN" },
      { name: "description", content: "Modern management console for your VPN fleet." },
      { name: "robots", content: "noindex" },
      { name: "theme-color", content: "#0a0b0d" },
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-status-bar-style", content: "black-translucent" },
      { property: "og:title", content: "ReignovaX VPN" },
      { property: "og:description", content: "Modern management console for your VPN fleet." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "twitter:title", content: "ReignovaX VPN" },
      { name: "twitter:description", content: "Modern management console for your VPN fleet." },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "manifest", href: "/manifest.webmanifest" },
      ...BRAND_ICONS,
    ],
  }),

  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Restore the operator's theme and density before first paint. Dark is
            the default; light is an explicit, persisted choice. */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "(function(){try{var e=document.documentElement;var t=localStorage.getItem('ui:theme')==='light'?'light':'dark';e.classList.toggle('light',t==='light');e.classList.toggle('dark',t==='dark');if(localStorage.getItem('ui:density')==='compact')e.classList.add('density-compact');var m=document.querySelector('meta[name=theme-color]');if(m)m.setAttribute('content',t==='light'?'#f5f6f8':'#0a0b0d');}catch(_){document.documentElement.classList.add('dark');}})();",
          }}
        />
        <HeadContent />
      </head>
      <body className="aurora-bg min-h-screen">
        {children}
        <Scripts />
      </body>
    </html>
  );
}


function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  useEffect(() => {
    registerServiceWorker();
    const stop = installChunkRecoveryListeners();
    // If the app is still alive 20s later, the deploy loaded fine — allow a
    // future update to self-recover again (delay avoids a reload loop).
    const t = window.setTimeout(clearChunkRecoveryFlag, 20_000);
    return () => {
      window.clearTimeout(t);
      stop();
    };
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      {/* Toasts disabled panel-wide by request — no toast host is mounted. */}
      {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
      <Outlet />

    </QueryClientProvider>
  );
}
