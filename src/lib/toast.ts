// Panel-wide toast policy.
//
// Errors and warnings no longer pop transient toasts: they are recorded in the
// notification inbox (`notification-store.ts`) with a severity so the admin can
// read them after the moment has passed. Success confirmations only toast where
// the outcome is not visible on screen (creates, bulk actions, clipboard,
// exports) via `{ important: true }`; everything else stays quiet. Loading
// spinners, `toast.promise` and the creation snackbar still go to Sonner.

import { toast as sonner } from "sonner";
import type { ExternalToast } from "sonner";
import { pushInboxEntry, type InboxSeverity } from "./notification-store";

export type NotifyOptions = ExternalToast & {
  /** Show a toast for a success/info call whose outcome needs confirmation. */
  important?: boolean;
  /** Alias for `important`. */
  toast?: boolean;
  /** Inbox entry source label. */
  source?: string;
  /** In-app route opened when the inbox entry is clicked. */
  href?: string;
  /** Override the inbox severity (defaults from the toast level). */
  severity?: InboxSeverity;
  /** Pass `false` for a toast-only notice that must not be stored in the inbox. */
  inbox?: boolean;
};

type Message = Parameters<typeof sonner>[0];

function titleOf(message: unknown, fallback: string): string {
  if (typeof message === "string") return message;
  if (typeof message === "number") return String(message);
  return fallback;
}

/** Strip wrapper-only options before handing them to Sonner. */
function sonnerOptions(opts?: NotifyOptions): ExternalToast | undefined {
  if (!opts) return undefined;
  const {
    important: _important,
    toast: _toast,
    source: _source,
    href: _href,
    severity: _severity,
    inbox: _inbox,
    ...rest
  } = opts;
  return rest;
}

function record(severity: InboxSeverity, message: unknown, opts?: NotifyOptions): string {
  const entry = pushInboxEntry({
    id: opts?.id != null ? String(opts.id) : undefined,
    severity: opts?.severity ?? severity,
    title: titleOf(message, severity === "info" ? "Notice" : "Something went wrong"),
    detail: opts?.description != null ? String(opts.description) : undefined,
    source: opts?.source,
    href: opts?.href,
  });
  return entry.id;
}

type PanelToast = {
  (message: Message, opts?: NotifyOptions): string | number;
  success: (message: Message, opts?: NotifyOptions) => string | number;
  info: (message: Message, opts?: NotifyOptions) => string | number;
  warning: (message: Message, opts?: NotifyOptions) => string | number;
  error: (message: Message, opts?: NotifyOptions) => string | number;
  message: typeof sonner.message;
  loading: typeof sonner.loading;
  promise: typeof sonner.promise;
  custom: typeof sonner.custom;
  dismiss: typeof sonner.dismiss;
};

const baseToast = ((message: unknown, opts?: NotifyOptions) =>
  sonner(message as never, sonnerOptions(opts))) as unknown as typeof sonner;

export const toast: PanelToast = Object.assign(baseToast, {
  success: ((message: unknown, opts?: NotifyOptions) => {
    // Undo actions must be clickable, so a toast carrying one always shows.
    const keep = opts?.important || opts?.toast || !!opts?.toasterId || !!opts?.action;
    if (!keep) return "";
    return sonner.success(message as never, sonnerOptions(opts));
  }) as typeof sonner.success,
  info: ((message: unknown, opts?: NotifyOptions) => {
    if (opts?.important || opts?.toast || opts?.action || opts?.toasterId) {
      return sonner.info(message as never, sonnerOptions(opts));
    }
    return record("info", message, opts);
  }) as typeof sonner.info,
  warning: ((message: unknown, opts?: NotifyOptions) => {
    const toastIt = !!(opts?.important || opts?.toast || opts?.action || opts?.toasterId);
    if (opts?.inbox === false) {
      return toastIt ? sonner.warning(message as never, sonnerOptions(opts)) : "";
    }
    const id = record("warning", message, opts);
    return toastIt ? sonner.warning(message as never, sonnerOptions(opts)) : id;
  }) as typeof sonner.warning,
  error: ((message: unknown, opts?: NotifyOptions) => {
    const toastIt = !!(opts?.important || opts?.toast || opts?.action || opts?.toasterId);
    if (opts?.inbox === false) {
      return toastIt ? sonner.error(message as never, sonnerOptions(opts)) : "";
    }
    const id = record("critical", message, opts);
    return toastIt ? sonner.error(message as never, sonnerOptions(opts)) : id;
  }) as typeof sonner.error,
  message: sonner.message,
  loading: sonner.loading,
  promise: sonner.promise,
  custom: sonner.custom,
  dismiss: sonner.dismiss,
});

export { pushInboxEntry };
