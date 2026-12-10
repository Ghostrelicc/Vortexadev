import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authed/update")({
  head: () => ({ meta: [
    { title: "Panel updates — ReignovaX VPN" },
    { name: "description", content: "ReignovaX VPN panel version and update status." },
    { property: "og:title", content: "Panel updates — ReignovaX VPN" },
    { property: "og:description", content: "ReignovaX VPN panel version and update status." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  beforeLoad: ({ preload }) => {
    // Redirecting during a preload makes the router recursively preload the
    // target while these matches are still being cached, which crashes with
    // "Cannot read properties of undefined (reading '_nonReactive')".
    if (preload) return;
    throw redirect({ to: "/" });
  },
  component: () => null,
});
