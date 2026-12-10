/** Xray X25519 keys are exactly 32 bytes: 43 unpadded base64url characters. */
export function isRealityKey(value: unknown): value is string {
  return typeof value === "string" && /^[-_A-Za-z0-9]{43}$/.test(value);
}

/** Xray accepts at most eight bytes for a short ID. */
export function isFullRealityShortId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-fA-F]{16}$/.test(value);
}