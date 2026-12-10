/** Changed server identities require explicit removal/re-enrollment of old trust. */
export function mayEnrollPin(existing: string | undefined, offered: string): boolean {
  return !existing || existing.toLowerCase() === offered.toLowerCase();
}