// Write fence for browser -> server panel-state saves.
//
// The server copy is the source of truth: a new browser, a new PC or a tab
// that missed a refresh must never be able to wipe it. A write is refused when
// it is based on a server revision the browser never saw (another tab or admin
// changed the store since), and a browser running old code (no `base` sent)
// may never empty or delete a store the server holds data for.
//
// Pure, so the rules can be unit-tested without a database.

/** True for a serialized store value that holds nothing. */
export function isEmptyValue(raw: string | null | undefined): boolean {
  if (raw == null) return true;
  const t = raw.trim();
  return t === "" || t === "null" || t === "[]" || t === "{}" || t === '""';
}

export interface FenceInput {
  /** Revision the server holds for this key; undefined = key not on server. */
  serverRev: number | undefined;
  /** Serialized value currently on the server (only needed for legacy writes). */
  serverValue?: string | null;
  /** Whether the request carried a `base` map at all (new clients always do). */
  hasBase: boolean;
  /** Revision this browser last saw for the key. */
  baseRev: number | undefined;
  /** New serialized value, or null for a removal. */
  next: string | null;
}

export type FenceVerdict = "allow" | "stale";

export function fenceWrite(input: FenceInput): FenceVerdict {
  const { serverRev, serverValue, hasBase, baseRev, next } = input;
  // Nothing on the server yet: seeding it can never lose data.
  if (serverRev === undefined) return "allow";
  if (hasBase) {
    return baseRev === serverRev ? "allow" : "stale";
  }
  // Legacy client (opened before the update): ordinary edits still go
  // through, but it may never empty or delete a store that holds data.
  const emptying = next === null || isEmptyValue(next);
  if (emptying && !isEmptyValue(serverValue ?? null)) return "stale";
  return "allow";
}

/** Keys whose previous value is kept in history when a write shrinks or removes it.
 *  High-churn time series (speed samples, charts, audit trails) are skipped. */
export function keepsHistory(key: string): boolean {
  return !/(hist|history|speed|series|audit|log|presence|snapshot)/i.test(key);
}

/** Old value is worth keeping when the new one removes or shrinks it. */
export function shouldArchive(prev: string | null | undefined, next: string | null): boolean {
  if (prev == null || isEmptyValue(prev)) return false;
  if (next === null) return true;
  return next.length < prev.length;
}

/** How many previous versions are kept per store. */
export const HISTORY_KEEP = 30;
