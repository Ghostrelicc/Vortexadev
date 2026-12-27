/**
 * Browser-side export helpers shared by every directory. CSV is built without
 * dependencies (safe for quotes, commas, newlines and null bytes); XLSX loads
 * SheetJS lazily so pages that never export don't pay for it.
 */
export type ExportColumn = { key: string; label: string };
export type ExportRow = Record<string, unknown>;

function cellToString(value: unknown): string {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") {
    try { return JSON.stringify(value); } catch { return String(value); }
  }
  return String(value);
}

function csvCell(value: string): string {
  // Guard against spreadsheet formula injection, then RFC 4180 quote.
  const safe = /^[=+\-@\t\r]/.test(value) && !/^-\d/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function normalizeRows(rows: ExportRow[], columns?: ExportColumn[]) {
  const cols = columns?.length
    ? columns
    : Array.from(new Set(rows.flatMap((r) => Object.keys(r)))).map((key) => ({ key, label: key }));
  const labels = cols.map((c) => c.label);
  const body = rows.map((r) => cols.map((c) => cellToString(r[c.key])));
  return { cols, labels, body };
}

export function toCsv(rows: ExportRow[], columns?: ExportColumn[]): string {
  const { labels, body } = normalizeRows(rows, columns);
  const lines = [labels.map(csvCell).join(",")];
  for (const row of body) lines.push(row.map(csvCell).join(","));
  return lines.join("\r\n");
}

export function toMarkdownTable(rows: ExportRow[], columns?: ExportColumn[]): string {
  const { labels, body } = normalizeRows(rows, columns);
  const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const lines = [
    `| ${labels.map(esc).join(" | ")} |`,
    `| ${labels.map(() => "---").join(" | ")} |`,
    ...body.map((r) => `| ${r.map(esc).join(" | ")} |`),
  ];
  return lines.join("\n");
}

export function toTsv(rows: ExportRow[], columns?: ExportColumn[]): string {
  const { body } = normalizeRows(rows, columns);
  return body.map((r) => r.map((c) => c.replace(/\t/g, " ").replace(/\r?\n/g, " ")).join("\t")).join("\n");
}

export function safeFilename(name: string, ext: string): string {
  const base = (name || "export").replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, "-").slice(0, 90) || "export";
  return base.toLowerCase().endsWith(`.${ext}`) ? base : `${base}.${ext}`;
}

export function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function downloadText(filename: string, text: string, mime = "text/plain;charset=utf-8") {
  downloadBlob(filename, new Blob(["\ufeff" + text], { type: mime }));
}

export async function downloadXlsx(filename: string, sheetName: string, rows: ExportRow[], columns?: ExportColumn[]) {
  const XLSX = await import("xlsx");
  const { cols, labels, body } = normalizeRows(rows, columns);
  const aoa = [labels, ...body];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws["!cols"] = cols.map((c, i) => ({
    wch: Math.min(48, Math.max(c.label.length + 2, ...body.slice(0, 200).map((r) => String(r[i] ?? "").length + 2))),
  }));
  if (rows.length) ws["!autofilter"] = { ref: ws["!ref"] || "A1:A1" };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, (sheetName || "Export").slice(0, 31));
  const out = XLSX.write(wb, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
  downloadBlob(safeFilename(filename, "xlsx"), new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
}

export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  document.execCommand("copy");
  ta.remove();
}

export function exportCsvFile(filename: string, rows: ExportRow[], columns?: ExportColumn[]) {
  downloadText(safeFilename(filename, "csv"), toCsv(rows, columns), "text/csv;charset=utf-8");
}
