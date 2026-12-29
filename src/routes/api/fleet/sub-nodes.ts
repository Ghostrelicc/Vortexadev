import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { requireAdmin } from "@/lib/panel-security";
import { agentCallFrom, agentFetch } from "@/lib/fleet.server";
import { kvGet } from "@/lib/panel-store.server";
import {
  advancedGrpcMode,
  buildClientFinalMask,
  buildXhttpExtra,
  externalProxyEndpoints,
  managedReverse,
  GLOBAL_CONFIG_SCOPE,
  PROFILE_SECRET_STORED,
} from "@/lib/node-configs";
import { transportObjects } from "@/lib/xray-transport-options";
import { nodeCustomConfigs } from "@/lib/node-configs.server";

/**
 * Mirror the panel's node fleet (and per-account node scope) into the MASTER
 * agent, which renders the public /sub/<token> subscription.
 *
 * THE "subscription shows one node" BUG. The browser has always POSTed here
 * (see fleet-sub-sync.ts), but the panel had no such route — nginx sends
 * /api/* to the panel app, not to the agent — so every mirror attempt 404'd.
 * With `fleet.subNodes` empty the agent could only advertise the box it runs
 * on, so an account assigned to five nodes still imported ONE server into
 * Xray. This route forwards the payload to the agent on loopback.
 */
const Body = z.object({
  nodes: z.array(z.record(z.string(), z.unknown())).max(2000).optional(),
  scopes: z.record(z.string(), z.array(z.string())).optional(),
  scopesMerge: z.boolean().optional(),
  configs: z.array(z.record(z.string(), z.unknown())).max(5000).optional(),
  accountConfigs: z.record(z.string(), z.array(z.string())).optional(),
});

export const Route = createFileRoute("/api/fleet/sub-nodes")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;

        const parsed = Body.safeParse(await request.json().catch(() => null));
        if (!parsed.success) {
          return Response.json({ ok: false, error: "invalid fleet payload" }, { status: 400 });
        }
        const savedAccountConfigs = kvGet("panel:kv:accountConfigs.v1");
        const domains = kvGet("panel:kv:nodeSlotDomains.v1") as
          Record<string, Record<string, string>> | undefined;
        const options = kvGet("panel:kv:nodeSlotOpts.v1") as
          | Record<string, Record<string, { host?: string; sni?: string; allowInsecure?: boolean }>>
          | undefined;
        const nodes = parsed.data.nodes?.map((node) => {
          if (typeof node.id !== "string") return node;
          const uuid = Array.isArray(node.aliases)
            ? node.aliases.find((alias) => typeof alias === "string" && alias !== node.id)
            : undefined;
          const localDomains = { ...(uuid ? domains?.[uuid] : undefined), ...domains?.[node.id] };
          const localOptions = { ...(uuid ? options?.[uuid] : undefined), ...options?.[node.id] };
          const defaults = domains?.[GLOBAL_CONFIG_SCOPE] ?? {};
          const defaultOptions = options?.[GLOBAL_CONFIG_SCOPE] ?? {};
          const keys = new Set(
            [
              ...Object.keys(defaults),
              ...Object.keys(defaultOptions),
              ...Object.keys(localDomains),
              ...Object.keys(localOptions),
            ].filter((key) => !key.endsWith("|listener")),
          );
          return {
            ...node,
            builtins: Object.fromEntries(
              [...keys].map((key) => {
                const base = key.split("|").slice(0, 3).join("|");
                return [
                  key,
                  {
                    ...defaultOptions[base],
                    ...defaultOptions[key],
                    ...localOptions[base],
                    ...localOptions[key],
                    address:
                      localDomains[key] ||
                      localDomains[base] ||
                      defaults[key] ||
                      defaults[base] ||
                      "",
                  },
                ];
              }),
            ),
          };
        });
        const configs = nodes?.flatMap((node) =>
          typeof node.id === "string"
            ? nodeCustomConfigs({
                id: node.id,
                uuid: Array.isArray(node.aliases)
                  ? node.aliases.find((ref) => typeof ref === "string" && ref !== node.id)
                  : undefined,
              })
                .filter((config) => config.enabled && !managedReverse(config))
                .map((config) => {
                  const {
                    echServerKey: _echKey,
                    realityMldsaSeed: _seed,
                    vlessDecryption,
                    advancedTransport,
                    ...publicConfig
                  } = config;
                  const options = transportObjects(advancedTransport ?? {}, config.transport);
                  const rawHeader = options.shared?.header as
                    | {
                        type?: string;
                        request?: { path?: string[]; headers?: { Host?: string[] } };
                      }
                    | undefined;
                  return {
                    ...publicConfig,
                    vlessDecryption: vlessDecryption ? PROFILE_SECRET_STORED : "",
                    xhttpClientExtra: buildXhttpExtra(config),
                    rawHttpHeader: rawHeader?.type === "http",
                    finalmask: buildClientFinalMask(config),
                    externalProxy: externalProxyEndpoints(config),
                    rawHttpPath: rawHeader?.request?.path?.[0],
                    rawHttpHost: rawHeader?.request?.headers?.Host?.[0],
                    upgradeEarlyData: options.outbound?.earlyData,
                    grpcAuthority: options.outbound?.authority,
                    verifyPeerCertByName: (
                      options.outbound?.tlsSettings as { verifyPeerCertByName?: string } | undefined
                    )?.verifyPeerCertByName,
                    grpcClientMulti: advancedGrpcMode(config) ? "on" : "off",
                  };
                })
            : [],
        );
        const result = await agentFetch<Record<string, unknown>>(
          agentCallFrom(request),
          "/fleet/sub-nodes",
          {
            method: "POST",
            body: JSON.stringify({
              ...parsed.data,
              nodes,
              configs,
              accountConfigs: savedAccountConfigs ?? undefined,
              replaceAccountConfigs: savedAccountConfigs != null,
            }),
          },
        );
        if (!result) {
          return Response.json({ ok: false, error: "agent unreachable" }, { status: 502 });
        }
        return Response.json({ ok: true, ...result });
      },
    },
  },
});
