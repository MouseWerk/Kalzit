import type { HTMLAttributes, ReactNode } from "react";
import { Icon, type SmallIconName } from "./Icon";

export type BadgeTone = "neutral" | "quiet" | "outlined" | "danger" | "warning";

interface BadgeProps extends Omit<HTMLAttributes<HTMLSpanElement>, "className"> {
  /**
   * `neutral` (default) for a fact about the row ("Dieser Browser"); `quiet` for a count or a
   * state that is not the point of the row; `outlined` for a state on a card's title line;
   * `danger` and `warning` only for a state that is a problem (an alert firing, a rule in error),
   * as a tinted fill with its word, never a colored frame. The word carries the meaning: the tint
   * is never the only sign.
   */
  tone?: BadgeTone;
  /** A 12 px icon before the text: only icons with a drawing of their own for 12 px. */
  icon?: SmallIconName | undefined;
  className?: string | undefined;
  children: ReactNode;
}

/** Badges side by side that wrap, as a named list (a team's roles, say). */
export function BadgeList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul className="badge-list" aria-label={label}>
      {children}
    </ul>
  );
}

/** One entry of a `BadgeList`. */
export function BadgeItem({ children, tone }: { children: ReactNode; tone?: BadgeTone }) {
  return (
    <li>
      <Badge tone={tone ?? "neutral"}>{children}</Badge>
    </li>
  );
}

/** A short word or count in a pill. It is text: its words are read where it stands. */
export function Badge({ tone = "neutral", icon, className, children, ...rest }: BadgeProps) {
  const classes = ["badge", tone === "neutral" ? null : `badge--${tone}`, className ?? null]
    .filter((part) => part !== null)
    .join(" ");
  return (
    <span className={classes} {...rest}>
      {icon === undefined ? null : <Icon name={icon} size="small" />}
      {children}
    </span>
  );
}
