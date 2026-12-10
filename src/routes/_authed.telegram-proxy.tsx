import { createFileRoute, redirect } from "@tanstack/react-router";

// The standalone Telegram Proxy page was removed: accounts are created from
// Accounts and settings live on Protocols → Telegram proxy. Old links redirect.
export const Route = createFileRoute("/_authed/telegram-proxy")({
  beforeLoad: () => {
    throw redirect({ to: "/protocols", search: { tab: "mtproto" } });
  },
});
