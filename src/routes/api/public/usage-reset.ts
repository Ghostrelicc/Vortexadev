// POST alias for the usage purge / reset endpoint.
//
// The panel used to send this as `DELETE /api/public/node-heartbeat` with a JSON
// body. Reverse proxies in front of the panel answer 400 Bad Request to a DELETE
// that carries a body, so the server-side ledger was never cleared and the
// account kept showing its old traffic after a reset. Same logic, POST verb.
import { createFileRoute } from "@tanstack/react-router";
import { purgeUsage } from "./node-heartbeat";

export const Route = createFileRoute("/api/public/usage-reset")({
  server: {
    handlers: {
      POST: async ({ request }) => purgeUsage(request),
    },
  },
});
