// Certificate fingerprint helpers shared by the two panel→node transports
// (HTTPS/1.1 in routes/api/public/node-rpc.ts and gRPC in node-grpc.server.ts).
//
// The node pins sha256 of its server.crt *file bytes* (handshake.py), while
// TLS only hands us the DER. PEM formatting differs between OpenSSL/Python
// versions (trailing newline, CRLF, 64 vs 76 column wrap), so a certificate
// is compared against every canonical encoding of the exact same key
// material instead of a single guess.
import { createHash } from "node:crypto";

/** Re-serialise DER as a PEM matching Python's default cert dump. */
export function pemEncode(der: Buffer, cols = 64, eol = "\n", trailingEol = true): Buffer {
  const b64 = der.toString("base64");
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += cols) lines.push(b64.slice(i, i + cols));
  const body = `-----BEGIN CERTIFICATE-----${eol}${lines.join(eol)}${eol}-----END CERTIFICATE-----${trailingEol ? eol : ""}`;
  return Buffer.from(body);
}

export const sha256hex = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/**
 * Every fingerprint this certificate can legitimately hash to, in priority
 * order. Index 0 is the canonical PEM form; the rest cover OpenSSL/Python
 * formatting variants and the raw DER hash.
 */
export function certFingerprints(der: Buffer): string[] {
  const forms = [
    pemEncode(der),                          // 64 cols, LF, trailing LF
    pemEncode(der, 64, "\n", false),         // no trailing newline
    pemEncode(der, 64, "\r\n"),              // CRLF
    pemEncode(der, 64, "\r\n", false),
    pemEncode(der, 76, "\n"),                // 76-col wrap
    pemEncode(der, 76, "\n", false),
    der,                                     // raw DER
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const f of forms) {
    const h = sha256hex(f);
    if (!seen.has(h)) { seen.add(h); out.push(h); }
  }
  return out;
}

/** First DER block of a PEM chain, or null when the text isn't a certificate. */
export function pemToDer(pem: string): Buffer | null {
  const m = /-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/.exec(pem);
  if (!m) return null;
  try {
    const der = Buffer.from(m[1].replace(/\s+/g, ""), "base64");
    return der.length > 0 ? der : null;
  } catch {
    return null;
  }
}

/**
 * True when `pem` is the certificate the panel pinned for this node. Accepts
 * the raw file bytes hash (what the agent reports) as well as every canonical
 * re-encoding of the same certificate.
 */
export function pemMatchesPin(pem: string, pin: string): boolean {
  const want = pin.toLowerCase();
  if (sha256hex(Buffer.from(pem)) === want) return true;
  // A node whose agent cert file holds a FULL chain reports the hash of the
  // whole file, while TLS only presents the leaf. Also accept the hash of the
  // leaf block exactly as it appears in such a file (with and without the
  // trailing newline), so a chain-promoted cert still matches its own pin.
  const block = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----\n?/.exec(pem);
  if (block) {
    const text = block[0];
    if (sha256hex(Buffer.from(text)) === want) return true;
    if (sha256hex(Buffer.from(text.replace(/\n$/, ""))) === want) return true;
    if (sha256hex(Buffer.from(`${text.replace(/\n$/, "")}\n`)) === want) return true;
  }
  const der = pemToDer(pem);
  if (!der) return false;
  return certFingerprints(der).includes(want);
}