import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authed/nodes-security")({
  beforeLoad: () => { throw redirect({ to: "/nodes", search: { section: "security" } }); },
});
