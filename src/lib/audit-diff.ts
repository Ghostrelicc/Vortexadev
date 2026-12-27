/**
 * Structured before → after diffs for audit log rows.
 *
 * The panel log endpoint currently returns only message/action/target fields;
 * this helper renders structured diffs whenever the server adds `changes`, or
 * `before`/`after` snapshots, so the presentation is ready without inventing
 * data when those fields are absent.
 */

export interface AuditChange {
  field: string;
  before: unknown;
  after: unknown;
}

export type AuditDiffSource = {
  before?: unknown;
  after?: unknown;
  changes?: unknown;
};

const SENSITIVE = /(password|passwd|secret|token|private[_-]?key|api[_-]?key|recovery[_-]?code)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function canonical(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  if (value === null || typeof value !== "object") return String(value);
  try {
    return JSON.stringify(value, Object.keys(value as Record<string, unknown>).sort());
  } catch {
    return String(value);
  }
}

function redact(field: string, value: unknown): unknown {
  if (value == null || value === "") return value;
  return SENSITIVE.test(field) ? "••••••" : value;
}

export function formatAuditValue(value: unknown): string {
  if (value === undefined || value === null || value === "") return "—";
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value === "string" || typeof value === "number") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function extractAuditChanges(entry: AuditDiffSource | null | undefined): AuditChange[] {
  if (!entry) return [];
  if (Array.isArray(entry.changes)) {
    const out: AuditChange[] = [];
    for (const item of entry.changes) {
      if (!isRecord(item)) continue;
      const field = String(item.field ?? item.key ?? item.path ?? "").trim();
      if (!field) continue;
      out.push({
        field,
        before: redact(field, item.before ?? item.from ?? item.old ?? null),
        after: redact(field, item.after ?? item.to ?? item.new ?? null),
      });
    }
    return out;
  }
  const { before, after } = entry;
  if (!isRecord(before) || !isRecord(after)) return [];
  const fields = Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).sort();
  const out: AuditChange[] = [];
  for (const field of fields) {
    const b = before[field];
    const a = after[field];
    if (canonical(b) === canonical(a)) continue;
    out.push({ field, before: redact(field, b), after: redact(field, a) });
  }
  return out;
}
