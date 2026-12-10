// PROMPT.md §10 — the panel-domain registry.
//
// This file replaces the single `panel:mirror:v1` JSON document that
// `GET/PUT /api/panel/state` used to serve. Every browser store that used to
// ride the mirror now has its OWN relational table, one row per entity, with
// the fields that are filtered/sorted/joined on promoted to real columns.
// `detail JSONB` carries only genuinely free-form nested fields (§10.1), and
// scalar settings land in `value_text` — never a whole-domain JSON blob.
//
// Shared by:
//   • scripts/pg-schema.mjs          (DDL)
//   • scripts/pg-backfill.mjs        (one-shot mirror → tables)
//   • src/lib/db/panel-state.repo.server.ts (runtime read/write, via loadRepoModule)
//
// The container (array | object | scalar) is recorded per key at write time,
// so a store's JSON shape round-trips exactly without the registry having to
// hard-code it.

const T = (name, prop, index) => ({ name, type: "TEXT", prop: prop ?? name, index: !!index });
const N = (name, prop) => ({ name, type: "BIGINT", prop: prop ?? name });
const F = (name, prop) => ({ name, type: "DOUBLE PRECISION", prop: prop ?? name });
const B = (name, prop) => ({ name, type: "BOOLEAN", prop: prop ?? name });

/**
 * key    — the browser storage key (the wire identity; the client never needs
 *          to know about tables).
 * domain — table suffix + `/api/v2/panel-state` grouping name.
 * id     — property to use as the row key for array-shaped values.
 * cols   — promoted real columns.
 */
export const PANEL_DOMAINS = [
  // ── genuinely relational, one table each ───────────────────────────────
  { key: "grvpn.address-aliases.v1", domain: "address_aliases", id: "id",
    cols: [T("name"), T("address", "address", true), N("created_at", "createdAt")] },
  { key: "grvpn.hosts.v1", domain: "hosts_registry", id: "id",
    cols: [T("node_id", "nodeId", true), T("address", "address", true), T("remark"), B("enabled")] },
  { key: "grvpn.regions.v1", domain: "regions", id: "id",
    cols: [T("name"), F("price_multiplier", "priceMultiplier"), N("created_at", "createdAt")] },
  { key: "grvpn.infra.providers.v1", domain: "infra_providers", id: "id",
    cols: [T("name"), T("url"), N("created_at", "createdAt")] },
  { key: "grvpn.invoiceSplits.v1", domain: "invoice_splits", id: "invoiceId",
    cols: [N("total_cents", "totalCents"), N("saved_at", "savedAt")] },
  { key: "grvpn.ports.v1", domain: "ports", id: "port",
    cols: [T("node_id", "nodeId", true), T("kind"), T("state", "state", true), T("label"),
           N("created_at", "createdAt"), N("changed_at", "updatedAt")] },
  { key: "grvpn.address-profiles.v1", domain: "address_profiles", cols: [] },
  { key: "grvpn.nodeHostEntries.v1", domain: "node_host_entries", cols: [] },
  { key: "grvpn.nodeHosts.v1", domain: "node_hosts", cols: [] },

  // ── config / settings-shaped: one row per node/plan/account ────────────
  { key: "grvpn.zivpn.nodeCfg.v1", domain: "zivpn_node_cfg",
    cols: [T("host"), T("sni"), T("obfs_source", "obfsSource"), N("changed_at", "updatedAt")] },
  { key: "grvpn.nodeProtoRoots.v1", domain: "node_proto_roots", cols: [] },
  { key: "grvpn.nodeSlotDomains.v1", domain: "node_slot_domains", cols: [] },
  { key: "grvpn.nodeServices.v1", domain: "node_services", cols: [] },
  { key: "grvpn.node-routing.v1", domain: "node_routing", cols: [] },
  { key: "grvpn.accountOutbound.v1", domain: "account_outbound", cols: [] },
  { key: "grvpn.planNodeAcl.v1", domain: "plan_node_acl", cols: [] },
  { key: "grvpn.planPricing.v1", domain: "plan_pricing", cols: [B("enabled")] },
  { key: "grvpn.capacity.plan.v1", domain: "capacity_plan", cols: [] },
  { key: "grvpn.ip-intel.v1", domain: "ip_intel", cols: [] },
  { key: "grvpn.node-push-status.v1", domain: "node_push_status", cols: [] },

  // ── append-only / journal-shaped ───────────────────────────────────────
  { key: "grvpn.nodeAudit.v1", domain: "node_audit", id: "id",
    cols: [T("node_id", "nodeId", true), N("at", "at"), T("action"), T("actor")] },
  { key: "grvpn.nodes.alerts.v2", domain: "node_alerts", id: "id",
    cols: [T("node_id", "nodeId", true), T("kind"), N("at", "at")] },
  { key: "grvpn.node.bench.v1", domain: "node_bench", cols: [N("at", "at")] },
  { key: "grvpn.concurrency.history.v1", domain: "concurrency_history", cols: [] },
  { key: "gr.fleet.history.v2", domain: "fleet_history", cols: [] },
  { key: "gr.fleet.history.last.v2", domain: "fleet_history_last", cols: [] },
  { key: "gr.fleet.retired.v2", domain: "fleet_retired", cols: [] },
  { key: "gr.node.history.v2", domain: "node_history", cols: [] },
  { key: "gr.user.activity.v1", domain: "user_activity", cols: [] },

  // ── small sets + scalar settings ───────────────────────────────────────
  { key: "grvpn.nodes.deleted.v1", domain: "nodes_deleted", cols: [] },
  { key: "grvpn.nodes.events.seen.v1", domain: "nodes_events_seen", cols: [] },
  { key: "grvpn.nodes.offlineNotified.v1", domain: "nodes_offline_notified", cols: [] },
  { key: "grvpn.zivpn.obfs.v1", domain: "zivpn_obfs", cols: [] },
  { key: "grvpn.hosts.global-address.v1", domain: "hosts_global_address", cols: [] },
  { key: "grvpn.routing.scope", domain: "routing_scope", cols: [] },
  { key: "grvpn.panelEdition.v1", domain: "panel_edition", cols: [] },
  { key: "grvpn.uptime.baseline", domain: "uptime_baseline", cols: [] },
  { key: "grvpn.bench.lastBootAt", domain: "bench_last_boot", cols: [] },
  { key: "grvpn.accountNodeScope.migratedRestricted.v1", domain: "scope_migrated", cols: [] },
  { key: "gr_currency", domain: "currency", cols: [] },
  { key: "gr_currency_rate", domain: "currency_rate", cols: [] },
  { key: "gr_currency_symbol", domain: "currency_symbol", cols: [] },
  { key: "gr_timezone", domain: "timezone", cols: [] },
];

const BY_KEY = new Map(PANEL_DOMAINS.map((d) => [d.key, d]));

/** Keys that never reach a table (owned elsewhere / device-local / volatile). */
export const NOT_MIRRORED = new Set([
  "grvpn.nodes.v1",
  "grvpn.accountNodeScope.v1",
  "gr.user.presence.v1",
  "gr.user.presence.v2",
  "grvpn.localStamp.v1",
  "theme",
]);

export const GENERIC_TABLE = "rel_pd_generic";

/** Registry entry for a storage key, or null when it has no dedicated table. */
export function domainFor(key) {
  return BY_KEY.get(key) ?? null;
}

/** Table a key's rows live in. Unregistered panel keys land in the shared
 *  overflow table — still one row per entity, never a whole-domain blob. */
export function tableFor(key) {
  const def = domainFor(key);
  return def ? `rel_pd_${def.domain}` : GENERIC_TABLE;
}

export function isGeneric(key) {
  return !domainFor(key);
}

// ── value ⇄ rows ─────────────────────────────────────────────────────────

const ID_CANDIDATES = ["id", "invoiceId", "port", "username", "nodeId", "key"];

function isPlainObject(v) {
  return v != null && typeof v === "object" && !Array.isArray(v);
}
function isScalar(v) {
  return v == null || typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}

function rowKeyFor(def, item, seq) {
  const props = def?.id ? [def.id, ...ID_CANDIDATES] : ID_CANDIDATES;
  if (isPlainObject(item)) {
    for (const p of props) {
      const v = item[p];
      if (typeof v === "string" && v) return v;
      if (typeof v === "number" && Number.isFinite(v)) return String(v);
    }
  }
  return `#${seq}`;
}

function splitItem(def, item) {
  if (isScalar(item)) return { detail: null, value_text: item == null ? null : String(item) };
  const cols = {};
  const detail = Array.isArray(item) ? { __value: item } : { ...item };
  for (const c of def?.cols ?? []) {
    const raw = Array.isArray(item) ? undefined : item[c.prop];
    if (raw === undefined) { cols[c.name] = null; continue; }
    cols[c.name] =
      c.type === "BOOLEAN" ? !!raw
      : c.type === "TEXT" ? String(raw)
      : Number.isFinite(Number(raw)) ? (c.type === "BIGINT" ? Math.trunc(Number(raw)) : Number(raw))
      : null;
    if (!Array.isArray(item)) delete detail[c.prop];
  }
  return { ...cols, detail, value_text: null };
}

function joinItem(def, row) {
  const detail = row.detail;
  if (detail == null) {
    const t = row.value_text;
    if (t == null) return null;
    if (t === "true") return true;
    if (t === "false") return false;
    const n = Number(t);
    return t !== "" && Number.isFinite(n) && String(n) === t ? n : t;
  }
  if (Object.prototype.hasOwnProperty.call(detail, "__value")) return detail.__value;
  const out = { ...detail };
  for (const c of def?.cols ?? []) {
    const v = row[c.name];
    if (v == null) continue;
    out[c.prop] = c.type === "BIGINT" || c.type === "DOUBLE PRECISION" ? Number(v) : v;
  }
  return out;
}

/**
 * Break a store's JSON value into rows. Returns the container so the exact
 * shape can be rebuilt, and one row per entity so reads are indexed SELECTs.
 */
export function valueToRows(key, value) {
  const def = domainFor(key);
  const now = Date.now();
  const rows = [];
  let container;

  if (Array.isArray(value)) {
    container = "array";
    const seen = new Set();
    value.forEach((item, i) => {
      let k = rowKeyFor(def, item, i);
      while (seen.has(k)) k = `${k}#${i}`;
      seen.add(k);
      rows.push({ item_key: k, seq: i, updated_at: now, ...splitItem(def, item) });
    });
  } else if (isPlainObject(value)) {
    container = "object";
    let i = 0;
    for (const [k, item] of Object.entries(value)) {
      rows.push({ item_key: k, seq: i++, updated_at: now, ...splitItem(def, item) });
    }
  } else {
    container = "scalar";
    rows.push({ item_key: "", seq: 0, updated_at: now, ...splitItem(def, value) });
  }
  return { container, rows };
}

/** Rebuild the exact JSON value a browser store expects. */
export function rowsToValue(key, container, rows) {
  const def = domainFor(key);
  const ordered = [...rows].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  if (container === "array") return ordered.map((r) => joinItem(def, r));
  if (container === "scalar") return ordered.length ? joinItem(def, ordered[0]) : null;
  const out = {};
  for (const r of ordered) out[r.item_key] = joinItem(def, r);
  return out;
}

// ── DDL ──────────────────────────────────────────────────────────────────

const RESERVED_COLS = new Set(["domain", "item_key", "seq", "value_text", "detail", "updated_at"]);

function tableDdl(table, def, generic) {
  for (const c of def?.cols ?? []) {
    if (RESERVED_COLS.has(c.name)) {
      throw new Error(`panel-domains: ${table} promotes reserved column "${c.name}"`);
    }
  }
  const extra = (def?.cols ?? []).map((c) => `  ${c.name} ${c.type},`).join("\n");
  const pk = generic ? "PRIMARY KEY (domain, item_key)" : "PRIMARY KEY (item_key)";
  const domainCol = generic ? "  domain TEXT NOT NULL,\n" : "";
  const idx = (def?.cols ?? [])
    .filter((c) => c.index)
    .map((c) => `CREATE INDEX IF NOT EXISTS idx_${table}_${c.name} ON ${table}(${c.name});`)
    .concat(
      // The overflow table accumulates rows from every unregistered key
      // (notably the per-node/per-account `grvpn.nodeSpeedHist.v2.*` series),
      // so it needs per-domain clustering for the ordered read and the
      // delete-by-domain that precedes each write.
      generic ? [`CREATE INDEX IF NOT EXISTS idx_${table}_domain_seq ON ${table}(domain, seq);`] : [],
    )
    .join("\n");
  return `CREATE TABLE IF NOT EXISTS ${table} (

${domainCol}  item_key TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 0,
${extra}
  value_text TEXT,
  detail JSONB,
  updated_at BIGINT NOT NULL DEFAULT 0,
  ${pk}
);
${idx}`;
}

export function panelDomainsDdl() {
  const parts = [
    `CREATE TABLE IF NOT EXISTS rel_panel_state_rev (
  storage_key TEXT PRIMARY KEY,
  container TEXT NOT NULL DEFAULT 'object',
  rev BIGINT NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL DEFAULT 0
);`,
    tableDdl(GENERIC_TABLE, null, true),
  ];
  for (const def of PANEL_DOMAINS) parts.push(tableDdl(`rel_pd_${def.domain}`, def, false));
  return parts.join("\n\n");
}
