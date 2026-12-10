// Global ZIVPN OBFS password shared across every node.
// Simple local-storage store; the panel pushes the value out to each
// node's ZIVPN agent when it changes.
const KEY = "grvpn.zivpn.obfs.v1";

function rand(len = 24) {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  const alpha = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let out = "";
  for (const b of bytes) out += alpha[b % alpha.length];
  return out;
}

export function getZivpnObfs(): string {
  if (typeof window === "undefined") return "";
  let v = window.localStorage.getItem(KEY);
  if (!v) {
    v = rand(28);
    window.localStorage.setItem(KEY, v);
  }
  return v;
}

export function setZivpnObfs(v: string) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(KEY, v.trim());
}

export function rotateZivpnObfs(): string {
  const v = rand(28);
  setZivpnObfs(v);
  return v;
}
