import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Compatibility route for public Telegram links.  Keeping this in the web
 * router makes direct navigation and refresh work even when nginx does not
 * proxy the legacy backend rewrite.
 */
export const Route = createFileRoute("/sub/webview/$token")({
  head: () => ({ meta: [
    { title: "Subscription webview — ReignovaX VPN" },
    { name: "description", content: "View your ReignovaX VPN subscription and connection profiles." },
    { property: "og:title", content: "Subscription webview — ReignovaX VPN" },
    { property: "og:description", content: "View your ReignovaX VPN subscription and connection profiles." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/sub/$token", params: { token: params.token }, search: { view: "webview" } });
  },
});
