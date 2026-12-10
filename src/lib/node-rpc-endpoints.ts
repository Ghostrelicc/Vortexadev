/** Control traffic must reach the agent, not a CDN's public web listener. */
export function nodeRpcHosts(...values: Array<string | null | undefined>): string[] {
  const hosts = values.map((v) => (v ?? "").trim())
    .filter((h, i, all) => !!h && !h.includes(":") && all.indexOf(h) === i);
  const ipv4 = (h: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h)
    && h.split(".").every((octet) => Number(octet) <= 255);
  return [...hosts.filter(ipv4), ...hosts.filter((h) => !ipv4(h))];
}

export function retryableNodeRpcError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  // Never retry certificate/authentication failures with account data.
  return /ENOTFOUND|EAI_AGAIN|getaddrinfo|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|timeout after|socket hang up/i.test(message);
}

export async function callNodeRpcHosts<T>(hosts: string[], call: (host: string) => Promise<T>): Promise<T> {
  let lastError: unknown = new Error("node unreachable");
  for (const host of hosts) {
    try { return await call(host); }
    catch (error) {
      if (!retryableNodeRpcError(error)) throw error;
      lastError = error;
    }
  }
  throw lastError;
}