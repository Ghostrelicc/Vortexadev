import { createFileRoute } from "@tanstack/react-router";
import { GiftsView } from "@/components/gifts/gifts-view";

export const Route = createFileRoute("/_authed/redeem-codes")({
  head: () => ({ meta: [
{ title: "Redeem codes — ReignovaX VPN" },
{ name: "description", content: "Manage ReignovaX VPN redeem codes." },
{ property: "og:title", content: "Redeem codes — ReignovaX VPN" },
{ property: "og:description", content: "Manage ReignovaX VPN redeem codes." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
] }),
  component: () => <GiftsView mode="redeem" />,
});