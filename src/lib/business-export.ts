import * as XLSX from "xlsx";
import { formatDateTime, getPanelTimezone, type Account, type BotUser, type LogEntry, type Payment, type WalletTx } from "@/lib/api";

type ExportData = {
  users: BotUser[];
  accounts: Account[];
  payments: Payment[];
  wallet: WalletTx[];
  logs: LogEntry[];
  pointsPerUnit: number;
  /** accountId -> authoritative measured usage (the same figure the panel's
   *  usage cards and the quota report read). The export used to print the raw
   *  `account.usedBytes` DB column, which lags the measured ledger, so the
   *  spreadsheet disagreed with every screen in the panel. */
  usedBytesByAccount?: Record<string, number>;
};

function addSheet(wb: XLSX.WorkBook, name: string, rows: Record<string, unknown>[]) {
  const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Status: "No records" }]);
  ws["!autofilter"] = { ref: ws["!ref"] || "A1:A1" };
  ws["!freeze"] = { xSplit: 0, ySplit: 1 };
  const headers = rows.length ? Object.keys(rows[0]) : ["Status"];
  ws["!cols"] = headers.map((header) => ({ wch: Math.min(50, Math.max(12, header.length + 3, ...rows.slice(0, 200).map((row) => String(row[header] ?? "").length + 2))) }));
  XLSX.utils.book_append_sheet(wb, ws, name);
}

export function exportBusinessWorkbook(data: ExportData) {
  const wb = XLSX.utils.book_new();
  wb.Props = { Title: "GRVPN Business Operations Export", Subject: "Users, accounts, purchases, points and audit history", Company: "GRVPN" };
  const userName = new Map(data.users.map((u) => [u.telegramId, u.telegramName]));

  addSheet(wb, "Summary", [{
    "Exported At": formatDateTime(new Date().toISOString()),
    Timezone: getPanelTimezone(),
    Users: data.users.length,
    Accounts: data.accounts.length,
    "Active Accounts": data.accounts.filter((a) => a.status === "active" || a.status === "trial").length,
    Purchases: data.payments.length,
    "Approved Revenue": data.payments.filter((p) => p.status === "approved").reduce((sum, p) => sum + p.amountCents, 0) / 100,
    "Points In Circulation": data.users.reduce((sum, u) => sum + u.points, 0),
    "Points Per Currency Unit": data.pointsPerUnit,
  }]);
  addSheet(wb, "Users", data.users.map((u) => ({
    "Telegram ID": u.telegramId, Name: u.telegramName, "Referral Code": u.referralCode,
    "Referred By": u.referredBy, Points: u.points, Referrals: u.referralsCount,
    "Joined At": u.joinedAt ? formatDateTime(u.joinedAt) : "", "First Purchase": u.firstPurchaseAt ? formatDateTime(u.firstPurchaseAt) : "",
    "Trial Used": u.trialUsedAt ? formatDateTime(u.trialUsedAt) : "", "Trial Reset Allowed": u.trialResetAllowed ? "Yes" : "No",

  })));
  addSheet(wb, "Accounts", data.accounts.map((a) => ({
    "Account ID": a.id, "Telegram ID": a.telegramId || "", User: userName.get(a.telegramId || "") || "",
    Username: a.username, Protocol: a.protocol.toUpperCase(), Status: a.status,
    "Created At": formatDateTime(a.createdAt), "Expires At": formatDateTime(a.expiresAt),
    "Used Bytes": data.usedBytesByAccount?.[String(a.id)] ?? a.usedBytes, "Quota GB": a.quotaGb, "IP Limit": a.ipLimit,
    "Upload Limit Kbps": a.speedUpKbps, "Download Limit Kbps": a.speedDnKbps, "Plan ID": a.planId || "",
  })));
  addSheet(wb, "Purchases", data.payments.map((p) => ({
    "Order ID": p.id, "Telegram ID": p.telegramId, User: p.telegramName || userName.get(p.telegramId) || "",
    Plan: p.planName || p.planId || "", Status: p.status, "Amount": p.amountCents / 100,
    Method: p.method || "manual", "Created At": formatDateTime(p.createdAt), Note: p.note || "",
  })));
  addSheet(wb, "Points Ledger", data.wallet.map((t) => ({
    "Transaction ID": t.id, "Date & Time": formatDateTime(t.ts), "Telegram ID": t.telegramId || "",
    User: userName.get(t.telegramId || "") || "", "Points Change": t.amountCents,
    "Balance After": t.balanceAfterCents, Reason: t.reason,
  })));
  addSheet(wb, "Audit Log", data.logs.map((l) => ({
    "Log ID": l.id, "Date & Time": formatDateTime(l.ts), Type: l.type, Level: l.level,
    Actor: l.actor || "system", Action: l.action, Target: l.target || "", Message: l.message,
  })));
  XLSX.writeFile(wb, `grvpn-business-export-${new Date().toISOString().slice(0, 10)}.xlsx`, { compression: true });
}
// ===========================================================================
// Generic tabular export (CSV / JSON / XLSX) — for any columns+rows dataset,
// used by logs, node lists, benchmarks, etc. Handles escaping and triggers a
// browser download; no server round-trip required.
// ===========================================================================

export interface ExportColumn<T = Record<string, unknown>> {
  key: keyof T & string;
  label: string;
  /** Optional value formatter, e.g. dates or enums. */
  format?: (value: unknown, row: T) => string | number;
}

function downloadBlob(content: BlobPart, mime: string, filename: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function csvEscape(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function rowsToRecords<T extends Record<string, unknown>>(columns: ExportColumn<T>[], rows: T[]) {
  return rows.map((row) =>
    Object.fromEntries(columns.map((c) => [c.label, c.format ? c.format(row[c.key], row) : (row[c.key] ?? "")])),
  );
}

export function exportTableToCsv<T extends Record<string, unknown>>(columns: ExportColumn<T>[], rows: T[], filename: string) {
  const header = columns.map((c) => csvEscape(c.label)).join(",");
  const body = rows
    .map((row) => columns.map((c) => csvEscape(c.format ? c.format(row[c.key], row) : row[c.key])).join(","))
    .join("\r\n");
  downloadBlob(`${header}\r\n${body}`, "text/csv;charset=utf-8", filename.endsWith(".csv") ? filename : `${filename}.csv`);
}

export function exportTableToJson<T extends Record<string, unknown>>(columns: ExportColumn<T>[], rows: T[], filename: string) {
  const records = rowsToRecords(columns, rows);
  downloadBlob(JSON.stringify(records, null, 2), "application/json", filename.endsWith(".json") ? filename : `${filename}.json`);
}

export function exportTableToXlsx<T extends Record<string, unknown>>(columns: ExportColumn<T>[], rows: T[], filename: string, sheetName = "Sheet1") {
  const records = rowsToRecords(columns, rows);
  const wb = XLSX.utils.book_new();
  addSheet(wb, sheetName, records as Record<string, unknown>[]);
  XLSX.writeFile(wb, filename.endsWith(".xlsx") ? filename : `${filename}.xlsx`, { compression: true });
}
