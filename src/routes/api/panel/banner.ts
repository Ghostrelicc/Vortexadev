// Panel-side SSH banner template mirror.
//
// The Settings screen POSTs the saved banner here after the backend write so
// the heartbeat endpoint can ship the resolved bundle to every node without a
// second admin action. This route used to be missing entirely, which is why
// the mirror call returned 404 Not Found on every Settings save.
//
//   GET  → { ok, rev, template, enabled, message, messageEnabled }
//   POST → { ok, rev }
//          body: { template?, enabled?, message?, messageEnabled? }
//
// Admin-only, same gate as every other /api/panel route.

import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";
import {
  getBannerEnabled,
  getBannerMessage,
  getBannerMessageEnabled,
  getBannerRev,
  getBannerTemplate,
  setBannerOptions,
  setBannerTemplate,
} from "@/lib/banner-store";

const jsonHeaders = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

export const Route = createFileRoute("/api/panel/banner")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        return new Response(
          JSON.stringify({
            ok: true,
            rev: getBannerRev(),
            template: getBannerTemplate(),
            enabled: getBannerEnabled(),
            message: getBannerMessage(),
            messageEnabled: getBannerMessageEnabled(),
          }),
          { headers: jsonHeaders },
        );
      },
      POST: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;

        let body: {
          template?: unknown;
          enabled?: unknown;
          message?: unknown;
          messageEnabled?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return Response.json(
            { ok: false, error: "invalid_json" },
            { status: 400 },
          );
        }
        // Templates are HTML-ish and can be long; cap so one save can't pin
        // an unbounded blob in the store.
        const tooLong = (v: unknown) => typeof v === "string" && v.length > 64_000;
        if (tooLong(body?.template) || tooLong(body?.message)) {
          return Response.json(
            { ok: false, error: "template_too_large" },
            { status: 413 },
          );
        }

        let rev = getBannerRev();
        if (typeof body?.template === "string") {
          rev = setBannerTemplate(body.template).rev;
        }
        // The toggles and the message travel with the same save, so one POST
        // is enough for the next heartbeat to carry every change.
        rev = setBannerOptions({
          ...(typeof body?.enabled === "boolean" ? { enabled: body.enabled } : {}),
          ...(typeof body?.messageEnabled === "boolean"
            ? { messageEnabled: body.messageEnabled }
            : {}),
          ...(typeof body?.message === "string" ? { message: body.message } : {}),
        }).rev;

        return new Response(JSON.stringify({ ok: true, rev }), {
          headers: jsonHeaders,
        });
      },
    },
  },
});

