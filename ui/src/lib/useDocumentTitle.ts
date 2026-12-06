import { useEffect } from "react";
import { type MessageKey, useI18n } from "../i18n/i18n";

/**
 * Sets the window title to "<page> – Kalzit" in the current language. `undefined` leaves it to
 * the page around (a section shown as a tab of another page).
 */
export function useDocumentTitle(page: MessageKey | undefined): void {
  const { t } = useI18n();
  const title = page === undefined ? undefined : t("app.documentTitle", { page: t(page) });
  useEffect(() => {
    if (title !== undefined) {
      document.title = title;
    }
  }, [title]);
}
