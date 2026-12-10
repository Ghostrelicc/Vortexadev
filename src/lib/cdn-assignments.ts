// Which accounts actually receive a given CDN endpoint.
// Mirrors the panel server rule: the account must opt in via its own cdnIds,
// the CDN's optional accountIds allow-list must include it, and the account's
// protocol group (ssh vs xray) must be one the CDN carries.

export interface CdnLike {
  id: string;
  protocols?: string[];
  accountIds?: string[];
}

export interface AccountLike {
  id: string;
  username: string;
  protocol?: string;
  cdnIds?: string[];
}

export function accountsForCdn<A extends AccountLike>(cdn: CdnLike, accounts: readonly A[]): A[] {
  const allow = cdn.accountIds ?? [];
  const groups = cdn.protocols ?? [];
  return accounts
    .filter((a) => (a.cdnIds ?? []).includes(cdn.id))
    .filter((a) => allow.length === 0 || allow.includes(a.id))
    .filter((a) => {
      if (!groups.length) return true;
      const group = a.protocol === "ssh" ? "ssh" : "xray";
      return groups.includes(group);
    })
    .sort((x, y) => x.username.localeCompare(y.username));
}
