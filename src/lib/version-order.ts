export function newestSemver(current: string | undefined, reported: string | undefined): string {
  const oldValue = String(current ?? "").replace(/^v/i, "");
  const newValue = String(reported ?? "").replace(/^v/i, "");
  if (!newValue) return oldValue === "pending" ? "node-1" : oldValue;
  if (!/^\d+\.\d+\.\d+/.test(oldValue)) return newValue;
  if (!/^\d+\.\d+\.\d+/.test(newValue)) return oldValue;
  const parts = (value: string) => value.split(/[.+-]/, 3).map((part) => Number(part) || 0);
  const a = parts(oldValue);
  const b = parts(newValue);
  for (let i = 0; i < 3; i += 1) {
    if ((b[i] ?? 0) > (a[i] ?? 0)) return newValue;
    if ((b[i] ?? 0) < (a[i] ?? 0)) return oldValue;
  }
  return newValue;
}