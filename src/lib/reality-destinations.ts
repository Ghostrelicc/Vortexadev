export interface RealityDest {
  port: 443 | 80;
  dest: string;
  serverNames: string[];
}

export const DEFAULT_REALITY_DESTS: RealityDest[] = [
  { port: 443, dest: "dash.cloudflare.com:443", serverNames: ["dash.cloudflare.com"] },
  { port: 80, dest: "dash.cloudflare.com:80", serverNames: ["dash.cloudflare.com"] },
];

export function parseRealityDests(v: unknown): RealityDest[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 16) throw new Error("Use at most 16 destinations");
  return v.map((raw) => {
    const port = Number(raw?.port);
    if (port !== 443 && port !== 80) throw new Error("Destination group must be 443 or 80");
    const dest = String(raw?.dest ?? "").trim().toLowerCase();
    const match = /^([a-z0-9.-]{1,253}):(\d{1,5})$/.exec(dest);
    if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) throw new Error("Destination must be domain:port (1–65535)");
    const serverNames = [...new Set<string>((Array.isArray(raw?.serverNames) ? raw.serverNames : []).map((x: unknown) => String(x).trim().toLowerCase()).filter(Boolean))];
    // The dest's certificate is always valid for its own hostname, so that
    // name must always be accepted — otherwise a renamed dest keeps stale
    // server names and REALITY falls back to the real site (x509 mismatch).
    if (!serverNames.includes(match[1])) serverNames.unshift(match[1]);
    if (serverNames.length > 16 || serverNames.some((n) => !/^[a-z0-9.-]{1,253}$/.test(n))) throw new Error("Invalid server names");
    return { port, dest, serverNames };
  });
}