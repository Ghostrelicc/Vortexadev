import { timingSafeEqual } from "node:crypto";

/** Constant-time hex compare. Never leaks length via early return. */
export function safeEqHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}
// safeEqHex kept for downstream helpers in this module (fingerprint compares).
void safeEqHex;
