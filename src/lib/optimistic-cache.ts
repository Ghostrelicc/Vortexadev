import type { QueryClient } from "@tanstack/react-query";

/**
 * Optimistic list helpers.
 *
 * Create / delete / update on this panel fan out to every node, so the server
 * round-trip can take a second or two. Waiting for it before touching the UI
 * is what makes the panel feel laggy. These helpers patch every cached list
 * that holds the row (any query whose key starts with `prefix`) right away and
 * hand back a rollback closure for the error path. The normal
 * `invalidateQueries` in `onSuccess` still reconciles with the server.
 */

type Row = Record<string, any>;

function snapshot(qc: QueryClient, prefix: unknown[]) {
  return qc.getQueriesData<unknown>({ queryKey: prefix });
}

export type Rollback = () => void;

function rollbackFor(qc: QueryClient, prev: ReturnType<typeof snapshot>): Rollback {
  return () => {
    for (const [key, data] of prev) qc.setQueryData(key, data);
  };
}

function mapLists(
  qc: QueryClient,
  prefix: unknown[],
  fn: (rows: Row[]) => Row[],
): Rollback {
  const prev = snapshot(qc, prefix);
  for (const [key, data] of prev) {
    if (!Array.isArray(data)) continue;
    if (data.length && typeof data[0] !== "object") continue;
    qc.setQueryData(key, fn(data as Row[]));
  }
  return rollbackFor(qc, prev);
}

/** Drop rows by id from every cached list under `prefix`. */
export function optimisticRemove(
  qc: QueryClient,
  prefix: unknown[],
  ids: string | string[],
  idKey = "id",
): Rollback {
  const set = new Set((Array.isArray(ids) ? ids : [ids]).map(String));
  return mapLists(qc, prefix, (rows) => rows.filter((r) => !set.has(String(r?.[idKey]))));
}

/** Shallow-merge `patch` into the matching rows of every cached list. */
export function optimisticPatch(
  qc: QueryClient,
  prefix: unknown[],
  ids: string | string[],
  patch: Row | ((row: Row) => Row),
  idKey = "id",
): Rollback {
  const set = new Set((Array.isArray(ids) ? ids : [ids]).map(String));
  return mapLists(qc, prefix, (rows) =>
    rows.map((r) =>
      set.has(String(r?.[idKey]))
        ? typeof patch === "function"
          ? (patch as (row: Row) => Row)(r)
          : { ...r, ...patch }
        : r,
    ),
  );
}

/** Cancel in-flight refetches so a background response can't clobber the patch. */
export async function pauseQueries(qc: QueryClient, prefix: unknown[]) {
  await qc.cancelQueries({ queryKey: prefix });
}
