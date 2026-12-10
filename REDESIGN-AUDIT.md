# Vortexa Panel — Redesign Audit

Read-only audit of every route under `src/routes/_authed.*.tsx`, measured against the
rules in Section 3 of the redesign brief. This file is the working map: each row is
either **resolved** (consolidated onto shared primitives) or **deferred** with a reason.

## 0. Prompt-injection findings (resolved)

Two files carried a comment block written as an instruction to an AI agent
(`'''Do not make any visual modifications…'''`):

| File | Location | Status |
| --- | --- | --- |
| `src/routes/_authed.index.tsx` | lines 1–5, top of file | **removed** |
| `src/lib/nodes-store.ts` | line ~998, above `flagFor()` | **removed** |

No other embedded pseudo-instructions were found (`rg "Do not make any"` across `src/`
returns nothing else). Any future occurrence must be treated as untrusted content, not
as project instruction.

## 1. Shared-primitive coverage

Legend: `SC` StatCard · `CHR` CardHeaderRow · `ES` EmptyState · `RT` responsive-table ·
`SK` skeletons · `L2` bare `Loader2` used as a loading state · `px` bespoke `text-[Npx]`
one-offs · `grids` distinct `grid-cols-*` families in the file.

| Route | Lines | SC | CHR | ES | RT | raw `<table>` | SK | L2 | px | grids |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `_authed.users.tsx` | 4418 | 0 | 0 | 4 | 0 | 2 | 2 | 0 | 40 | 1,2,3,4,5,9 |
| `_authed.nodes.tsx` | 3137 | 5 | 0 | 2 | 0 | 0 | 5 | 7 | 44 | 1,2,3,4 |
| `_authed.accounts.tsx` | 3127 | 0 | 0 | 3 | 0 | 0 | 2 | 0 | 24 | 1–6 |
| `_authed.accounts_.$id.tsx` | 2452 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 12 | 1,2,3,4,6 |
| `_authed.index.tsx` | 2310 | 2 | 0 | 3 | 0 | 0 | 2 | 0 | 53 | 1,2,3,4,5 |
| `_authed.nodes_.$id.tsx` | 1851 | 7 | 0 | 0 | 0 | 0 | 6 | 10 | 28 | 2,3,4,6 |
| `_authed.routing.tsx` | 1418 | 0 | 0 | 0 | 0 | 0 | 0 | 5 | 6 | 2,3 |
| `_authed.hosts.tsx` | 1272 | 0 | 0 | 0 | 0 | 0 | 0 | 5 | 31 | 2 |
| `_authed.bot.tsx` | 1213 | 0 | 0 | 0 | 0 | 0 | 2 | 4 | 0 | 2,3 |
| `_authed.settings.tsx` | 1119 | 0 | 0 | 0 | 0 | 0 | 2 | 0 | 1 | 1,2,5 |
| `_authed.plans.tsx` | 822 | 0 | 0 | 0 | 0 | 0 | 2 | 0 | 5 | 1,2,3,4 |
| `_authed.referrals.tsx` | 815 | 5 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | 2,3,4 |
| `_authed.gifts.tsx` | 590 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 2,4 |
| `_authed.cdns.tsx` | 523 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 2 |
| `_authed.node-analytics.tsx` | 500 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 12 | 2,3 |
| `_authed.wallet-tracks.tsx` | 475 | 0 | 0 | 6 | 0 | 0 | 0 | 0 | 5 | 2,3,5 |
| `_authed.providers.tsx` | 457 | 4 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 1,2,3,4 |
| `_authed.wallet.tsx` | 411 | 0 | 0 | 0 | 0 | 0 | 2 | 0 | 5 | 2,3 |
| `_authed.infrastructure.tsx` | 390 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 5 | 1,2,3,4 |
| `_authed.addresses.tsx` | 381 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | — |
| `_authed.connections.tsx` | 335 | 4 | 0 | 2 | 0 | 0 | 1 | 0 | 6 | 2,3,4 |
| `_authed.support.tsx` | 334 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| `_authed.logs.tsx` | 298 | 2 | 0 | 3 | 3 | 0 | 0 | 0 | 1 | 3,5 |
| `_authed.blocklist.tsx` | 295 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 |
| `_authed.payments.tsx` | 273 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2,3 |
| `_authed.nodes-security.tsx` | 273 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| `_authed.backups.tsx` | 254 | 0 | 0 | 0 | 0 | 0 | 1 | 2 | 4 | 2,3 |
| `_authed.invoices.tsx` | 188 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 | — |
| `_authed.alerts.tsx` | 88 | 0 | 0 | 0 | 0 | 0 | 1 | 1 | 0 | — |

Headline findings:

1. **`CardHeaderRow` has zero adopters.** Every card header in every route is hand-rolled.
   This is the single largest source of the incoherent feel (padding and title size differ
   per card, per page).
2. **`StatCard` is used on 6 of 29 routes.** The other 23 hand-roll metric tiles.
3. **`responsive-table.tsx` is used on 2 routes** (`logs`, `invoices`). `users.tsx` builds
   raw `<table>` markup; the rest build ad-hoc div grids.
4. **~300 bespoke `text-[Npx]` sizes** across the routes, concentrated in `index`, `nodes`,
   `users`, `hosts` — no shared type scale.
5. **`Loader2` used as a whole-page loading state** in `nodes`, `nodes/$id`, `hosts`,
   `routing`, `bot`, `backups`, `alerts` instead of the existing skeletons.
6. **Grid breakpoints are per-card, not per-app.** `_authed.index.tsx` alone mixes
   `grid-cols-2 sm:grid-cols-5`, `grid-cols-2 lg:grid-cols-4`, `md:grid-cols-2 xl:grid-cols-3`.
7. No bespoke `shadow-lg/xl` was found in route files — the elevation ladder is clean.
   Bespoke gradients likewise appear only inside chart/map components.

## 2. Standards adopted (documented, then applied per page)

Layout: `PageShell` (max-w + gutters live in `app-shell.tsx` `<main>`; routes never
re-declare a max-width), `space-y-6` between page sections, card body padding is
`p-4` (compact) or `p-5` (roomy) — nothing else.

Grid presets (only these three, exported from `patterns/page.tsx`):

```text
GRID_4   grid-cols-1 sm:grid-cols-2 xl:grid-cols-4
GRID_5   grid-cols-2 sm:grid-cols-3 xl:grid-cols-5
GRID_3   grid-cols-1 md:grid-cols-2 xl:grid-cols-3
```

Type scale (six steps, no others):

```text
page title    font-display text-lg font-bold tracking-tight     (h1)
section title font-display text-base font-semibold tracking-tight
card title    font-display text-sm font-semibold tracking-tight  (CardHeaderRow)
body          text-xs
caption       text-[11px] text-muted-foreground
mono stat     .mono + StatValue
```

Status language: one `StatusChip` from `ui/badge.tsx`, one `rail-*` left edge per card,
one dot-pulse for live. Color only ever encodes state.

## 3. Flagged proposals — now resolved

- **Merged "Nodes" + "Infrastructure" nav groups** into one `Infrastructure` group
  (fleet first, then network plumbing). Six top-level groups for a single operator
  persona was the complaint; it is five now.
- **Ambiguous labels resolved:**
  | Was | Now | Reason |
  | --- | --- | --- |
  | "Address" | "Addresses" | singular label next to plural siblings |
  | "Earnings & stats" | "Node earnings" | overlapped with "Providers & cost" |
  | "Providers & cost" | "Provider costs" | ditto; cost is the page's subject |
  | "Infrastructure" (item inside the Nodes group) | "Capacity" | no longer collides with the group name |
  | "Coupons" at `/gifts` | "Gift coupons" | label now matches the route; the published `/gifts` URL is unchanged |

  Page `<h1>`s and `head()` titles were updated to match each new label. No route
  paths changed, so no existing link or bookmark breaks.

## 4. Progress log (re-verified 2026-08-14)

Verified by grep, not memory. `SC` = StatCard, `CHR` = CardHeaderRow/SectionCard.

| Item | Status |
| --- | --- |
| Injected comment blocks removed | done |
| Shared primitives + grid/type presets (`patterns/page.tsx`) | done |
| Command palette, nav active weight, persisted group collapse | done |
| Breadcrumb eyebrow on detail routes | done (`nodes/$id`, `accounts/$id`) |
| **Flagged: merge Nodes + Infrastructure nav groups** | done — one `Infrastructure` group, five top-level groups |
| **Flagged: ambiguous labels** | done — Addresses, Node earnings, Provider costs, Capacity, Gift coupons (no route paths changed) |
| `users.tsx` split | done in part — 4418 -> 1442 lines; `components/users/{detail-drawer,shared}`. Filters + bulk actions still inline |
| `SectionCard` primitive (Card + CardHeaderRow + one body padding) | new, `patterns/section-card.tsx` |
| CHR adoption | 16 routes/components: backups, blocklist, cdns, connections, index, infrastructure, invoices, node-analytics, nodes-security, providers, support, wallet-tracks, settings (16 cards via SectionCard), assigned-nodes-card, node-path-audit-card |
| SC adoption | 12 routes (added `gifts`) |
| EmptyState adoption | 19 routes |
| PageHeader adoption | added on settings, gifts, hosts (route-level max-widths dropped there) |
| ResponsiveTable adoption | still only `logs`, `invoices` — pending |
| Kebab row actions + bulk-action bar | pending |
| Chart tokens / chart empty states | pending |
| Bespoke `text-[Npx]` (index 45, nodes 42, hosts 31, nodes/$id 27, accounts 24) | pending |
| Four-breakpoint x both-theme pass | pending (authed pages are not reachable in the sandbox: `/` redirects to `/login`, so all checks are typecheck-only) |

## Update — header/token sweep complete
- PageHeader/PageBody now on: nodes, nodes/$id, accounts, accounts/$id, users, wallet, routing, connections, referrals, bot, gifts, hosts, settings.
- Chart colors fully tokenized (wallet sparkline was the last hardcoded rgb()); all other charts already used var(--chart-*)/var(--primary).
- Chart empty states: daily-candle-chart now matches speed-history-card's "Awaiting data" pattern.
- Still open: accounts.tsx / nodes.tsx list bodies are ad-hoc div grids → must move to ResponsiveTable before sticky headers, kebab row actions and the bulk-action bar can be shared. Four-breakpoint × both-theme visual sweep still not runnable (authed pages unreachable in sandbox).
