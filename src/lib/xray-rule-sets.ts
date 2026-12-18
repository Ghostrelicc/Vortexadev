export const XRAY_RULE_SETS_KEY = "xrayRuleSets.v1";
export const XRAY_FLEET_SCOPE = "@fleet";

export type XrayRuleSet = { domains: string[]; ips: string[]; autoRefresh?: boolean };
export type XrayRuleSetScopes = Record<string, XrayRuleSet>;

export const EMPTY_XRAY_RULE_SET: XrayRuleSet = { domains: [], ips: [] };

export function parseXrayRuleSet(value: unknown): XrayRuleSet | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { domains, ips, autoRefresh } = value as Partial<XrayRuleSet>;
  const domainTag = /^(?:geosite:|ext:[a-z0-9][a-z0-9_-]{0,63}\.dat:)[a-z0-9][a-z0-9_-]{0,63}(?:@[a-z0-9_-]{1,32})?$/;
  const ipTag = /^(?:geoip:|ext:[a-z0-9][a-z0-9_-]{0,63}\.dat:)[a-z0-9][a-z0-9_-]{0,63}$/;
  const valid = (list: unknown, pattern: RegExp): list is string[] =>
    Array.isArray(list) && list.length <= 64 && list.every((item: unknown) =>
      typeof item === "string" && pattern.test(item) && !/\s/.test(item));
  if (!valid(domains, domainTag) || !valid(ips, ipTag) ||
      (autoRefresh !== undefined && typeof autoRefresh !== "boolean")) return null;
  return { domains: [...new Set(domains)], ips: [...new Set(ips)], ...(autoRefresh ? { autoRefresh } : {}) };
}

export function effectiveXrayRuleSet(scopes: XrayRuleSetScopes | null | undefined, nodeId: string): XrayRuleSet {
  return parseXrayRuleSet(scopes && Object.hasOwn(scopes, nodeId) ? scopes[nodeId] : scopes?.[XRAY_FLEET_SCOPE])
    ?? EMPTY_XRAY_RULE_SET;
}
