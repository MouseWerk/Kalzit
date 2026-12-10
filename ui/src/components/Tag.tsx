import type { HTMLAttributes, ReactNode } from "react";
import { Icon } from "./Icon";
import "./tag.css";

interface TagBase extends Omit<HTMLAttributes<HTMLSpanElement>, "className"> {
  /** Code, labels and keys (`severity = critical`): the monospaced font, without ligatures. */
  mono?: boolean;
  /** Further classes for the place the tag sits in (layout only). */
  className?: string | undefined;
  children: ReactNode;
}

/**
 * A tag that can be removed has a small close button after its text that calls `onRemove`; its
 * name is `removeLabel` ("Remove step filter"), since an icon alone says nothing.
 */
export type TagProps = TagBase &
  (
    | { onRemove?: undefined; removeLabel?: undefined }
    | { onRemove: () => void; removeLabel: string }
  );

/**
 * A small chip for a value that belongs to something (a label, a filter, a step), optionally
 * with a button that removes it (board KitCss087, frame 8: `region = eu` and its close button).
 * A neutral pill in a hairline, never a colored frame. Its text is read where it stands.
 */
export function Tag({
  mono = false,
  onRemove,
  removeLabel,
  className,
  children,
  ...rest
}: TagProps) {
  const classes = ["tag", mono ? "tag--mono" : null, className ?? null]
    .filter((part) => part !== null)
    .join(" ");
  return (
    <span className={classes} {...rest}>
      {children}
      {onRemove === undefined ? null : (
        <button
          type="button"
          className="tag__remove target-pad"
          aria-label={removeLabel}
          onClick={onRemove}
        >
          <Icon name="close" />
        </button>
      )}
    </span>
  );
}
