import type { ReactNode, SyntheticEvent } from "react";

export interface DisclosureProps {
  /** The line that opens and closes it ("Erweiterte Optionen"). */
  summary: ReactNode;
  /** Open when it first shows. */
  defaultOpen?: boolean;
  /** Called with the new state when it opens or closes. */
  onToggle?: ((open: boolean) => void) | undefined;
  /** Further classes for the place it sits in (layout only). */
  className?: string | undefined;
  children: ReactNode;
}

/**
 * Content that opens on demand (board KitCss087, frame 8: "Erweiterte Optionen"): the
 * browser's own `<details>`, so the keyboard (Enter, Space) and screen readers (expanded,
 * collapsed) work as everywhere, with a quiet chevron that turns when open instead of the
 * browser's filled triangle. The content stays in the page and is found by the browser's search.
 * The summary has no class: the page's rule for text disclosures (`summary:not([class])` in
 * styles/components.css) draws it, so it looks like every other disclosure in the app.
 */
export function Disclosure({
  summary,
  defaultOpen = false,
  onToggle,
  className,
  children,
}: DisclosureProps) {
  return (
    <details
      className={className === undefined ? "disclosure-block" : `disclosure-block ${className}`}
      open={defaultOpen || undefined}
      onToggle={
        onToggle === undefined
          ? undefined
          : (event: SyntheticEvent<HTMLDetailsElement>) => onToggle(event.currentTarget.open)
      }
    >
      <summary>{summary}</summary>
      {children}
    </details>
  );
}
