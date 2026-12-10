/* Panel-side mirror of the node agent's `_login_name()` (node/agent/services/ssh.py).
 *
 * `vortexa-<username>` is the ONLY Linux login the node creates — the old plain
 * username alias was dropped — so every profile / QR / bot message the panel
 * hands to a client MUST carry this exact name or the client app fails
 * authentication even with the correct password.
 *
 * Long names are truncated the same way the agent does it (Linux caps logins at
 * 32 chars): `vortexa-<first 15 chars>-<first 8 hex of sha256(base)>`. A tiny
 * synchronous SHA-256 lives here because the browser's WebCrypto digest is
 * async and profile rendering is not. */

const LOGIN_PREFIX = "vortexa-";

function sha256Hex(input: string): string {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const H = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  const bytes = Array.from(new TextEncoder().encode(input));
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(Math.floor(bitLen / 2 ** (8 * i)) & 0xff);

  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  const w = new Uint32Array(64);
  for (let off = 0; off < bytes.length; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] =
        ((bytes[off + i * 4] << 24) | (bytes[off + i * 4 + 1] << 16) |
          (bytes[off + i * 4 + 2] << 8) | bytes[off + i * 4 + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    const next = [a, b, c, d, e, f, g, h];
    for (let i = 0; i < 8; i++) H[i] = (H[i] + next[i]) >>> 0;
  }
  return H.map((x) => x.toString(16).padStart(8, "0")).join("");
}

/** Drop any number of leading `vortexa-` prefixes so every helper here is
 *  idempotent: accounts are STORED already prefixed, so naive re-prefixing
 *  would produce `vortexa-vortexa-ibrahim`. Mirrors the agent's
 *  `_strip_login_prefix()`. */
function stripPrefix(value: string): string {
  let v = String(value ?? "").trim();
  while (v.toLowerCase().startsWith(LOGIN_PREFIX)) v = v.slice(LOGIN_PREFIX.length);
  return v.replace(/^-+/, "");
}

function sanitize(value: string): string {
  return stripPrefix(value).replace(/[^A-Za-z0-9_-]/g, "-") || "user";
}

function capped(base: string): string {
  const raw = `${LOGIN_PREFIX}${base}`;
  if (raw.length <= 32) return raw;
  const keep = 32 - LOGIN_PREFIX.length - 9;
  return `${LOGIN_PREFIX}${base.slice(0, keep)}-${sha256Hex(base).slice(0, 8)}`;
}

/** The Linux login the node creates for an account: `vortexa-<username>`.
 *
 * LOGIN vs IDENTITY. The login is the only string a client ever types, so it
 * stays human-readable and username-derived. Identity is a different thing: the
 * account's stable UUID keys every byte counter, session row and quota ledger,
 * on the panel and on every node. Recreating a deleted username reuses the
 * login string but gets a brand-new UUID, so it can never inherit the old
 * account's usage or sessions. `accountId` is accepted for call-site
 * compatibility and deliberately ignored.
 *
 * Linux caps logins at 32 chars, so long names become
 * `vortexa-<first 15 chars>-<first 8 hex of sha256(name)>`, matching the agent. */
export function sshLoginName(username: string, _accountId?: string): string {
  return capped(sanitize(username));
}

/** The only login spelling an account can own: `vortexa-<username>`. Kept as a
 *  plural helper because purge/reset call sites fan names out into a list. */
export function sshLoginNames(username?: string, _accountId?: string): string[] {
  return username ? [capped(sanitize(username))] : [];
}

/** The spelling an SSH account is STORED under, exactly like `zivpnUsername()`
 *  namespaces ZIVPN names. Typing `ibrahim` saves `vortexa-ibrahim`, so the
 *  panel username IS the Linux login and no call site has to append anything
 *  at login/lookup time. Idempotent. */
export function sshUsername(username: string): string {
  const base = stripPrefix(username);
  return base ? capped(sanitize(base)) : "";
}


