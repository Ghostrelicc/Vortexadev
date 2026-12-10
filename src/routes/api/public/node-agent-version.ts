// The node agent version this panel build ships.
//
// `src/lib/nodes-store.ts` polls this to confirm an update actually landed on
// a box. FastAPI proxies `/api/public/node-agent-version` to this server
// (`_strip_api_and_call`), but no handler existed here, so it 404'd.
//
// The version is inlined at build time from `node/VERSION` — the Worker
// runtime has no repo filesystem to read at request time.
import { createFileRoute } from "@tanstack/react-router";
import versionRaw from "../../../../node/VERSION?raw";

const VERSION = String(versionRaw ?? "").trim().replace(/^v/i, "");

export const Route = createFileRoute("/api/public/node-agent-version")({
  server: {
    handlers: {
      GET: async () =>
        Response.json(
          { ok: true, version: VERSION },
          { headers: { "cache-control": "no-store" } },
        ),
    },
  },
});
