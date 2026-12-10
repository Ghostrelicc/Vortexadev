// Per-node service state: installed / running + a bounded log tail.
// Logs are deletable — "Clear on server" wipes the tail from this store
// which is the master's source of truth on the frontend until the
// agent-side log RPC lands.

export type SvcId = "ssh" | "xray" | "nginx" | "zivpn";
export interface SvcState {
  installed: boolean;
  on: boolean;
  logs: string[];        // newest last
  updatedAt: number;
}
type Store = Record<string, Partial<Record<SvcId, SvcState>>>;

const KEY = "grvpn.nodeServices.v1";
const MAX_LOG_LINES = 300;

function read(): Store {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? (v as Store) : {};
  } catch { return {}; }
}
function write(s: Store) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {}
}

function seedLogs(nodeId: string, svc: SvcId): string[] {
  const now = Date.now();
  const base: Record<SvcId, string[]> = {
    ssh: [
      "sshd started, listening on 0.0.0.0:22",
      "accepted publickey for admin from 203.0.113.7 port 51334",
      "session opened for user admin by (uid=0)",
      "session closed for user admin",
    ],
    xray: [
      "Xray 25.1.30 started",
      "listening TCP 443 (VLESS-TCP/TLS)",
      "listening TCP 8443 (VLESS-XHTTP/TLS)",
      "listening TCP 80 (VMESS-HTTPUpgrade)",
      "reality: pinned x25519 keypair loaded",
      "accepted vless-ws 198.51.100.44 -> outbound direct (32.1 KB/s)",
    ],
    nginx: [
      "nginx/1.24.0 started",
      "listening 0.0.0.0:443 ssl http2 (TLS front)",
      "reload ok — config test successful",
      "upstream xray 127.0.0.1:10000 healthy",
    ],
    zivpn: [
      "ZiVPN UDP server started on :5667",
      "handshake ok from 203.0.113.22, mtu=1400",
      "peer 203.0.113.22 rx=1.2 MB tx=810 KB",
    ],
  };
  return base[svc].map((line, i) =>
    `[${new Date(now - (base[svc].length - i) * 4500).toISOString()}] ${line}`,
  );
}

function ensure(nodeId: string, svc: SvcId): SvcState {
  const s = read();
  const cur = s[nodeId] ?? {};
  if (!cur[svc]) {
    cur[svc] = {
      installed: true,
      on: true,
      logs: seedLogs(nodeId, svc),
      updatedAt: Date.now(),
    };
    s[nodeId] = cur;
    write(s);
  }
  return cur[svc]!;
}

export function getSvc(nodeId: string, svc: SvcId): SvcState {
  return ensure(nodeId, svc);
}
export function getAll(nodeId: string): Record<SvcId, SvcState> {
  return {
    ssh: ensure(nodeId, "ssh"),
    xray: ensure(nodeId, "xray"),
    nginx: ensure(nodeId, "nginx"),
    zivpn: ensure(nodeId, "zivpn"),
  };
}
function patch(nodeId: string, svc: SvcId, fn: (s: SvcState) => SvcState) {
  const s = read();
  const cur = s[nodeId] ?? {};
  const now = fn(cur[svc] ?? ensure(nodeId, svc));
  cur[svc] = { ...now, updatedAt: Date.now() };
  s[nodeId] = cur;
  write(s);
  return cur[svc]!;
}
export function setInstalled(nodeId: string, svc: SvcId, installed: boolean) {
  return patch(nodeId, svc, (st) => ({
    ...st,
    installed,
    on: installed ? st.on : false,
    logs: [...st.logs, `[${new Date().toISOString()}] ${installed ? "install ok — service ready" : "uninstall complete — binaries removed"}`].slice(-MAX_LOG_LINES),
  }));
}
export function setOn(nodeId: string, svc: SvcId, on: boolean) {
  return patch(nodeId, svc, (st) => ({
    ...st,
    on,
    logs: [...st.logs, `[${new Date().toISOString()}] service ${on ? "started" : "stopped"} via panel`].slice(-MAX_LOG_LINES),
  }));
}
export function appendLog(nodeId: string, svc: SvcId, line: string) {
  return patch(nodeId, svc, (st) => ({
    ...st,
    logs: [...st.logs, `[${new Date().toISOString()}] ${line}`].slice(-MAX_LOG_LINES),
  }));
}
export function clearLogs(nodeId: string, svc: SvcId) {
  return patch(nodeId, svc, (st) => ({ ...st, logs: [] }));
}
