# Deliver assigned accounts to a fresh node without waiting or manual re-pin

## The problem

When a node is newly installed and accounts are assigned to it, the push replies
"queued for first heartbeat (node not paired yet)" and the accounts do not land
until several minutes later (or until an operator clicks Force re-pin).

Root cause found in the code: the pending user set is stored under the panel's
registry row id, while the node's heartbeat is handled under the id the agent
reports (its label or its stable UUID). When those two names differ, the
heartbeat never finds a pending set to hand back, so the only delivery path left
is a direct RPC — which is exactly what Force re-pin triggers.

## Changes

1. Make the pending user set alias-aware (`src/lib/heartbeat/user-sets.server.ts`)
   - On write, mirror the set under every known name of the node: registry row
     id, node label, and stable UUID.
   - On read, if nothing is stored under the requested name, resolve the node's
     other names through the sync registry and the durable store, then cache the
     newest row back under the requested name.

2. Deliver on the very first paired heartbeat
   (`src/lib/heartbeat/beat-finalize.server.ts`, `src/lib/heartbeat/handler.ts`)
   - Use the alias-aware read so a fresh node gets its set on its first beat
     (cadence is ~4 s), instead of waiting for a later reconciliation.
   - Keep confirming delivery when the node echoes the matching revision, so the
     node card flips from "not delivered" to "pushed" on its own.

3. Honest status wording (`src/lib/node-sync.server.ts`)
   - When the set is mirrored and the node is beating, report it as "saved —
     delivering on next heartbeat" rather than "node not paired yet", and keep
     `applied:false` until the node confirms.

4. Regression tests
   - A pending set written under the registry id is returned to a heartbeat that
     arrives under the node UUID, and vice versa.
   - First-pair heartbeat returns `users` + `usersRev`; the follow-up beat with
     the matching rev marks the node confirmed.

## Verification

TypeScript check, the node-sync/heartbeat test files, the full Vitest suite, and
a production build. No `node/` agent files change, so the node version stays as
it is.
