import { createFileRoute, redirect } from "@tanstack/react-router";
import { BRAND_NAME } from "@/lib/brand";

/**
 * Compatibility route for public Telegram links.  Keeping this in the web
 * router makes direct navigation and refresh work even when nginx does not
 * proxy the legacy backend rewrite.
 */
export const Route = createFileRoute("/sub/webview/$token")({
  head: () => ({ meta: [
    { title: `Subscription usage · ${BRAND_NAME}` },
    { name: "description", content: `View your ${BRAND_NAME} usage.` },
    { property: "og:title", content: `Subscription usage · ${BRAND_NAME}` },
    { property: "og:description", content: `View your ${BRAND_NAME} usage.` },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/sub/$token", params: { token: params.token }, search: { view: "webview" } });
  },
});
