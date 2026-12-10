// Single source of truth for every client-facing path this panel can hand out.
//
// Three things have to agree or a client fails at handshake time:
//   1. the profile generator (src/lib/connection-profiles.ts)
//   2. the nginx template (backend/nginx/panel.conf.tpl)
//   3. the rendered nginx config on each live node
//
// (1) and (2) are asserted against each other by src/lib/client-paths.test.ts.
// (3) is checked at runtime by the node agent's `net.paths` RPC and by
// scripts/verify-xhttp-paths.sh at apply time. When (3) drifts the node serves
// an HTML error page on the path and the client reports
// "unexpected response version. Expecting 0 but actually 111".

export type XhttpMode = "auto" | "packet-up" | "stream-up" | "stream-one";
export type PathProtocol = "vmess" | "vless" | "trojan";
export type PathTransport = "ws" | "xhttp" | "httpupgrade";

/** Transport → protocol → path, for transports without a mode dimension. */
export const REAL_PATHS: Record<string, Record<string, string>> = {
  ws: { vmess: "/assets", vless: "/stream", trojan: "/media" },
  xhttp: { vmess: "/upload", vless: "/download", trojan: "/content" },
  httpupgrade: { vmess: "/live", vless: "/events", trojan: "/channel" },
};

/** xHTTP `mode` is an inbound-level setting in Xray, so every mode is a
 *  separate inbound behind its OWN path. A stream-one client pointed at the
 *  stream-up path fails the handshake. */
export const XHTTP_MODE_PATHS: Record<string, Record<string, string>> = {
  "stream-up": { vmess: "/upload", vless: "/download", trojan: "/content" },
  "stream-one": { vmess: "/video", vless: "/playback", trojan: "/manifest" },
  "packet-up": { vmess: "/telemetry", vless: "/metrics", trojan: "/collect" },
  auto: { vmess: "/edge", vless: "/gateway", trojan: "/relay" },
};

export type ClientPath = {
  path: string;
  transport: PathTransport;
  /** "" for ws / httpupgrade. */
  mode: XhttpMode | "";
  protocol: PathProtocol;
};

/** Flattened table — every path a generated profile can contain. */
export const CLIENT_PATH_TABLE: ClientPath[] = [
  ...(["ws", "httpupgrade"] as const).flatMap((transport) =>
    (["vmess", "vless", "trojan"] as const).map((protocol) => ({
      path: REAL_PATHS[transport][protocol],
      transport,
      mode: "" as const,
      protocol,
    })),
  ),
  ...(["stream-up", "stream-one", "packet-up", "auto"] as const).flatMap((mode) =>
    (["vmess", "vless", "trojan"] as const).map((protocol) => ({
      path: XHTTP_MODE_PATHS[mode][protocol],
      transport: "xhttp" as const,
      mode,
      protocol,
    })),
  ),
];

/** Distinct paths (stream-up shares the plain xhttp paths). */
export const ALL_CLIENT_PATHS: string[] = [...new Set(CLIENT_PATH_TABLE.map((p) => p.path))];

/** Paths an xHTTP mode needs to be live before a CDN may advertise it. */
export function pathsForMode(mode: XhttpMode): string[] {
  const byProto = XHTTP_MODE_PATHS[mode] ?? {};
  return Object.values(byProto);
}
