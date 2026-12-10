# Phase C decision — deployment topology

**Decision: Option 1 — keep the ROLE-split monolith.**

`frontend/` and `backend/` remain thin Dockerfile + `install.sh` wrappers around
the single `src/` codebase, differentiated by `ROLE=web` / `ROLE=worker`.

## Why

- Independent scaling, restarts, and deploys of the web and worker processes are
  already achieved by the ROLE split — the practical benefits of Option 2 are
  mostly already in hand.
- The panel is maintained by one team; there is no plan to swap the frontend or
  hand it to a separate team, which is the main thing that justifies a hard
  process boundary.
- TanStack server functions give end-to-end types across the boundary. Option 2
  would replace that with hand-maintained HTTP contracts, at roughly the cost of
  Phases 0–2 combined.
- `/api/v2/*` already exists as a real HTTP surface, so an external consumer (or
  a future separate frontend) can be added later without the full split.

## Revisit if

- A second, independently-owned frontend appears (e.g. mobile or reseller panel).
- API versioning must be enforced by process boundary rather than convention.
- Web and worker deploy cadences genuinely diverge.

If any of those become true, scope Option 2 as `PROMPT-3.md` on its own — it must
not be folded into Phase A/B.
