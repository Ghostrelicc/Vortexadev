// Serves the node uninstaller script.
//
// The delete dialog tells the admin to run
// `curl -fsSL <panel>/api/public/node-uninstall | sudo bash`, but no handler
// existed, so curl fetched the SPA's 404 HTML and `bash` silently did nothing:
// the agent kept running and kept POSTing heartbeats after the node was
// deleted in the panel. The script is inlined at build time — the Worker
// runtime has no repo filesystem at request time.
import { createFileRoute } from "@tanstack/react-router";
import scriptRaw from "../../../../node/uninstall.sh?raw";

const SCRIPT = String(scriptRaw ?? "");

const headers = {
  "content-type": "text/x-shellscript; charset=utf-8",
  "cache-control": "no-store",
} as const;

export const Route = createFileRoute("/api/public/node-uninstall")({
  server: {
    handlers: {
      GET: async () => new Response(SCRIPT, { headers }),
      HEAD: async () => new Response(null, { headers }),
    },
  },
});
