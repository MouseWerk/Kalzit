import { useI18n } from "../i18n/i18n";
import { IconButton } from "./IconButton";
import "./pagination.css";

export interface PaginationProps {
  /** The page shown, counted from 1. */
  page: number;
  /** How many pages there are; left out where a list only knows whether more follow (a cursor). */
  pageCount?: number | undefined;
  /** Whether a next page follows; by default while `page` is below `pageCount`. */
  hasNext?: boolean | undefined;
  onPrevious: () => void;
  onNext: () => void;
  /** Both buttons answer no clicks (while a page loads). */
  disabled?: boolean;
  /** What is paged, for the navigation's name ("Audit-Log"); "Seiten" when left out. */
  label?: string | undefined;
  /** Further classes for the place it sits in (layout only). */
  className?: string | undefined;
}

/**
 * Page by page through a long list (board KitCss087, frame 8: `‹ Seite 2 von 14 ›`): the
 * previous and next page as quiet icon buttons around where the list stands. A navigation
 * landmark with its own name; the position is announced when it changes. At the first or last
 * page (and while a page loads) a button is only marked unavailable (`aria-disabled`), not
 * disabled: the button just pressed keeps the focus, so the keyboard does not fall to the page.
 */
export function Pagination({
  page,
  pageCount,
  hasNext,
  onPrevious,
  onNext,
  disabled = false,
  label,
  className,
}: PaginationProps) {
  const { t } = useI18n();
  const next = hasNext ?? (pageCount !== undefined && page < pageCount);
  const noPrevious = disabled || page <= 1;
  const noNext = disabled || !next;
  return (
    <nav
      className={className === undefined ? "pagination" : `pagination ${className}`}
      aria-label={label ?? t("common.pagination.label")}
    >
      <IconButton
        icon="back"
        label={t("common.pagination.previous")}
        aria-disabled={noPrevious}
        onClick={noPrevious ? undefined : onPrevious}
        tipAlign="start"
      />
      <span className="pagination__status" aria-live="polite">
        {pageCount === undefined
          ? t("common.pagination.page", { page })
          : t("common.pagination.pageOf", { page, count: pageCount })}
      </span>
      <IconButton
        icon="chevron"
        label={t("common.pagination.next")}
        aria-disabled={noNext}
        onClick={noNext ? undefined : onNext}
      />
    </nav>
  );
}
