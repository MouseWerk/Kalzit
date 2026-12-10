import { initialsOf } from "./initials";
import "./avatar.css";

/** 1.375rem inside a dense row, 1.5rem by default (lists of people), 1.75rem on a card's head. */
export type AvatarSize = "small" | "medium" | "large";

export interface AvatarProps {
  /** The person's or team's name; the avatar shows its initials. */
  name: string;
  size?: AvatarSize;
  /**
   * Whether the avatar stands alone: then it is an image named by `name`. Next to the written
   * name (the default) it is decoration and hidden from screen readers, which read the name.
   */
  alone?: boolean;
  /** Further classes for the place it sits in (layout only). */
  className?: string | undefined;
}

/**
 * A person's or team's initials in a round neutral badge (board KitCss087, frame 8), where there
 * is no picture. No color per person: the tint is the same for everyone.
 */
export function Avatar({ name, size = "medium", alone = false, className }: AvatarProps) {
  const classes = ["avatar", size === "medium" ? null : `avatar--${size}`, className ?? null]
    .filter((part) => part !== null)
    .join(" ");
  return alone ? (
    <span className={classes} role="img" aria-label={name}>
      {initialsOf(name)}
    </span>
  ) : (
    <span className={classes} aria-hidden="true">
      {initialsOf(name)}
    </span>
  );
}
