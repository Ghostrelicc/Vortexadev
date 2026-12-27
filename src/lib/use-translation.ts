import { useLang } from "@/lib/i18n";

/** Convenience hook so components only import one function. */
export function useTranslation() {
  return useLang();
}
