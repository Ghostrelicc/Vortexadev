// Install identity + deleted-node list.
//
// Why this endpoint exists: the panel keeps a browser-side copy of its stores
// (nodes, accounts, settings) for instant warm-start. That copy outlives the
// panel itself, so after an uninstall + fresh install — or after deleting a
// node and restarting the panel — the admin's browser re-hydrated its OWN old
// mirror and showed nodes and data that no longer exist.
//
// Every install mints a stable id, stored in the durable panel store. The
// browser remembers which install its cached copy belongs to; on a mismatch it
// throws the whole cached copy away before anything reads it. Tombstoned
// (deleted) node ids ride along so a delete can never come back from cache.

import { createFileRoute } from "@tanstack/react-router";
import { kvGet, kvPut } from "@/lib/panel-store.server";
import { requireAdmin } from "@/lib/panel-security";
import { listTombstones } from "@/lib/node-tombstone.server";

const KEY = "panelInstallId.v1";

// The installer writes PANEL_INSTALL_ID into agent.env: a NEW UUID on every
// fresh install ("remove old installation"), the SAME UUID when the operator
// chooses "keep old data". When it is absent (older installs, dev) the id
// stored in the panel database is used, so existing browsers keep their data.
function envInstallId(): string {
  try {
    const v = typeof process !== "undefined" ? process.env?.PANEL_INSTALL_ID : undefined;
    return typeof v === "string" ? v.trim() : "";
  } catch {
    return "";
  }
}

function installId(): string {
  const fromEnv = envInstallId();
  if (fromEnv) {
    if (kvGet(KEY) !== fromEnv) kvPut(KEY, fromEnv);
    return fromEnv;
  }
  const cur = kvGet(KEY);
  if (typeof cur === "string" && cur.trim()) return cur.trim();
  const minted =
    globalThis.crypto?.randomUUID?.() ??
    `install-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  kvPut(KEY, minted);
  return minted;
}

export const Route = createFileRoute("/api/public/panel-identity")({
  server: {
    handlers: {
      GET: async ({ request }) =>
        Response.json(
          {
            ok: true,
            installId: installId(),
            ...(requireAdmin(request) ? {} : { deletedNodes: Object.keys(listTombstones()) }),
          },
          { headers: { "cache-control": "no-store" } },
        ),
    },
  },
});
