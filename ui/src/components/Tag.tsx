import type { HTMLAttributes, ReactNode } from "react";
import { Icon } from "./Icon";
import "./tag.css";

interface TagBase extends Omit<HTMLAttributes<HTMLSpanElement>, "className" | "onToggle"> {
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
type Removable =
  | { onRemove?: undefined; removeLabel?: undefined }
  | { onRemove: () => void; removeLabel: string };

/**
 * A tag that can be chosen is a toggle button (`aria-pressed`): a filter among several, a
 * suggested question. Chosen, it has a quiet neutral tint and a stronger weight, never a colored
 * frame. It cannot be removed as well: a chosen filter that can also go away is two controls.
 */
type Selectable =
  | { selected?: undefined; onToggle?: undefined; disabled?: undefined }
  | {
      selected: boolean;
      onToggle: (selected: boolean) => void;
      /** Shown, but it cannot be chosen right now. */
      disabled?: boolean | undefined;
      onRemove?: undefined;
      removeLabel?: undefined;
    };

export type TagProps = TagBase & Removable & Selectable;

/**
 * A small chip for a value that belongs to something (a label, a filter, a step), optionally
 * with a button that removes it (board KitCss087, frame 8: `region = eu` and its close button),
 * or as a whole a toggle that can be chosen. A neutral pill in a hairline, never a colored frame.
 * Its text is read where it stands.
 */
export function Tag(props: TagProps) {
  const {
    mono = false,
    onRemove,
    removeLabel,
    selected,
    onToggle,
    disabled,
    className,
    children,
    ...rest
  } = props;
  const classes = [
    "tag",
    mono ? "tag--mono" : null,
    onToggle === undefined ? null : "tag--selectable",
    className ?? null,
  ]
    .filter((part) => part !== null)
    .join(" ");
  if (onToggle !== undefined) {
    // The span's own attributes do not fit a button; a selectable tag takes only its title and data.
    const { title, id } = rest;
    return (
      <button
        type="button"
        className={classes}
        aria-pressed={selected === true}
        disabled={disabled === true}
        title={title}
        id={id}
        onClick={() => onToggle(selected !== true)}
      >
        {children}
      </button>
    );
  }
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
