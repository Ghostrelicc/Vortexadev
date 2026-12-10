import type { AppliedNodeReport } from "@/lib/node-applied.functions";

export type DeliveryAccount = { id?: string; uuid?: string; accountUuid?: string; username?: string; protocol?: string };
const clean = (value: unknown) => String(value ?? "").trim().toLowerCase();

export function accountDelivery(report: AppliedNodeReport | undefined, account: DeliveryAccount): "pushed" | "pending" | "failed" | "unknown" {
  if (!report) return "unknown";
  const mirror = report.mirrored;
  const source = mirror && mirror.ackedAt > 0 && mirror.at >= report.confirmedAt ? mirror : report.confirmedAt > 0 ? report : null;
  if (source) {
    const plane = account.protocol === "ssh" ? "ssh" : account.protocol === "zivpn" ? "zivpn" : account.protocol ? "xray" : null;
    const ids = new Set(source.accountIds.map(clean));
    const identity = [account.id, account.uuid, account.accountUuid].some((id) => id && ids.has(clean(id)));
    const lists = plane ? [source.users[plane]] : Object.values(source.users);
    const name = clean(account.username);
    // SSH accounts live on the node under their login handle (vortexa-<name>).
    const names = new Set([name, plane === "ssh" && name && !name.startsWith("vortexa-") ? `vortexa-${name}` : ""].filter(Boolean));
    if ((identity && !plane) || lists.some((list) => list.some((user) => names.has(clean(user))))) return "pushed";
    // The node confirmed this exact account id on a plane that serves users:
    // a renamed/handle-mismatched username must not show "not delivered".
    if (identity && plane && source.users[plane].length > 0) return "pushed";
  }
  if (report.last && !report.last.ok && !report.last.held) return "failed";
  return "pending";
}

export function deliverySummary(report: AppliedNodeReport | undefined, accounts: readonly DeliveryAccount[]) {
  const pushed = accounts.filter((account) => accountDelivery(report, account) === "pushed").length;
  const failed = accounts.filter((account) => accountDelivery(report, account) === "failed").length;
  return { pushed, failed, pending: accounts.length - pushed - failed, assigned: accounts.length };
}