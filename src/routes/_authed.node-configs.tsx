import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authed/node-configs")({
  beforeLoad: () => {
    throw redirect({ to: "/configs", replace: true });
  },
});
