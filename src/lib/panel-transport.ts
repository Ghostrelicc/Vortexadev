export function panelApiBase(protocol: string, hostname: string, development: boolean, demoPort?: string): string {
  const loopback = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(hostname);
  if (development && loopback) {
    const port = Number(demoPort);
    if (Number.isInteger(port) && port >= 1024 && port <= 65535) return "http://127.0.0.1:" + port;
    return "http://localhost:8002";
  }
  if (protocol !== "https:") throw new Error("Open the panel over HTTPS before sending account data.");
  return "";
}