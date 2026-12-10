// Canonical account identity.
//
// There is exactly ONE identity in the panel: the ACCOUNT UUID. Every store,
// scope, ledger and node payload keys off it. The protocol row id
// ("vless-a7ae8247") and the username are NOT identities — the username is a
// human-facing reference (and the SSH login seed), nothing more.
//
// Legacy alias resolution (row id / credential uuid fallbacks) has been
// removed: panels and nodes are reinstalled onto the UUID-only architecture.

export interface AccountLike {
  id?: string | null;
  uuid?: string | null;
  accountUuid?: string | null;
  username?: string | null;
}

/** The canonical key for an account object: the account UUID. */
export function accountKey(a: AccountLike | null | undefined): string {
  return String(a?.accountUuid || a?.uuid || a?.id || "").trim();
}
