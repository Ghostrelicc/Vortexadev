// Browser-side notification inbox with severity.
//
// Action errors and warnings used to fire as toasts, which interrupted the
// admin mid-task and vanished before they could be read. They now land here
// (shown inside the header's NotificationInbox alongside server alerts,
// pending payments and support messages) and stay until dismissed.
//
// Stored under the browser-local `ui:` namespace (never mirrored to the
// server, like alert rules), so each admin keeps their own inbox.

import { useSyncExternalStore } from "react";
import { installServerBackedStorage } from "@/lib/panel-storage";

const KEY = "ui:notifications:v1";
const EVT = "ui:notifications-change";
const MAX_ENTRIES = 60;

export type InboxSeverity = "critical" | "warning" | "info";

export type InboxEntry = {
  id: string;
  severity: InboxSeverity;
  title: string;
  detail?: string;
  source?: string;
  at: number;
  read?: boolean;
  /** Optional in-panel route the row opens. */
  href?: string;
};

function normalizeSeverity(value: unknown): InboxSeverity {
  if (value === "critical" || value === "error") return "critical";
  if (value === "warning" || value === "warn") return "warning";
  return "info";
}

function parse(raw: unknown): InboxEntry[] {
  if (!Array.isArray(raw)) return [];
  return (raw as InboxEntry[])
    .filter((e) => e && typeof e.id === "string" && typeof e.title === "string")
    .map((e) => ({
      ...e,
      severity: normalizeSeverity(e.severity),
      at: typeof e.at === "number" ? e.at : Date.now(),
    }))
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_ENTRIES);
}

export function alertTone(level: string) {
  if (level === "critical")
    return { rank: 0, label: "Critical", icon: "🚨", color: "text-destructive" };
  if (level === "warn" || level === "warning")
    return { rank: 1, label: "Warning", icon: "⚠️", color: "text-warning" };
  return { rank: 2, label: "Info", icon: "ℹ️", color: "text-info" };
}

export function inboxTone(severity: InboxSeverity) {
  if (severity === "critical")
    return { rank: 0, label: "Critical", icon: "🚨", color: "text-destructive" };
  if (severity === "warning")
    return { rank: 1, label: "Warning", icon: "⚠️", color: "text-warning" };
  return { rank: 2, label: "Info", icon: "ℹ️", color: "text-info" };
}

let storageInstalled = false;

function rawRead(): InboxEntry[] {
  // Same first-read swap the root route performs, so modules evaluated before
  // the root (e.g. under test or an early import) still hit the panel store.
  if (!storageInstalled && typeof window !== "undefined") {
    storageInstalled = true;
    installServerBackedStorage();
  }
  if (typeof localStorage === "undefined") return [];
  try {
    return parse(JSON.parse(localStorage.getItem(KEY) || "[]"));
  } catch {
    return [];
  }
}

let cache: InboxEntry[] = rawRead();
let snapshot = JSON.stringify(cache);

/** Refresh the in-memory mirror when another writer changed the store. */
function read(): InboxEntry[] {
  const next = rawRead();
  const serialized = JSON.stringify(next);
  if (serialized !== snapshot) {
    cache = next;
    snapshot = serialized;
  }
  return cache;
}

function write(next: InboxEntry[]) {
  const clean = parse(next);
  const serialized = JSON.stringify(clean);
  cache = clean;
  snapshot = serialized;
  try {
    localStorage.setItem(KEY, serialized);
  } catch {
    /* quota / private mode */
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVT));
}

export function listInboxEntries(): InboxEntry[] {
  return read();
}

/** Add an entry. Repeating the same id refreshes it instead of duplicating. */
export function pushInboxEntry(input: {
  id?: string;
  severity?: InboxSeverity | "error" | "warn";
  title: string;
  detail?: string;
  source?: string;
  at?: number;
  href?: string;
}): InboxEntry {
  read();
  const title = String(input.title || "").trim() || "Something went wrong";
  const detail = input.detail ? String(input.detail) : undefined;
  const at = input.at ?? Date.now();
  const id = input.id || `inbox_${at.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  // Suppress an identical repeat arriving in a burst (e.g. a polling failure).
  const existing = cache.find((e) => e.id === id);
  if (existing && existing.title === title && existing.detail === detail) return existing;
  const entry: InboxEntry = {
    id,
    severity: normalizeSeverity(input.severity),
    title,
    detail,
    source: input.source,
    at,
    read: false,
    href: input.href,
  };
  write([entry, ...cache.filter((e) => e.id !== id)]);
  return entry;
}

export function dismissInboxEntry(id: string): void {
  read();
  write(cache.filter((e) => e.id !== id));
}

export function clearInboxEntries(): void {
  cache = [];
  snapshot = "[]";
  try {
    localStorage.setItem(KEY, "[]");
  } catch {
    /* quota / private mode */
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVT));
}

export function markInboxEntriesRead(): void {
  read();
  write(cache.map((e) => (e.read ? e : { ...e, read: true })));
}

export function openInboxCount(entries: InboxEntry[] = cache): number {
  return entries.filter((e) => !e.read).length;
}

function subscribe(cb: () => void) {
  if (typeof window === "undefined") return () => {};
  const handler = () => {
    read();
    cb();
  };
  window.addEventListener(EVT, cb);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(EVT, cb);
    window.removeEventListener("storage", handler);
  };
}

export function useInboxEntries(): InboxEntry[] {
  return useSyncExternalStore(
    subscribe,
    () => cache,
    () => [],
  );
}
