import { createFileRoute } from "@tanstack/react-router";
import { GiftsView } from "@/components/gifts/gifts-view";

export const Route = createFileRoute("/_authed/gifts")({
  head: () => ({ meta: [
{ title: "Gift coupons — ReignovaX VPN" },
{ name: "description", content: "Manage ReignovaX VPN gift coupons." },
{ property: "og:title", content: "Gift coupons — ReignovaX VPN" },
{ property: "og:description", content: "Manage ReignovaX VPN gift coupons." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
] }),
  component: () => <GiftsView mode="coupon" />,
});
