import type { HTMLAttributes, ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

export type BadgeTone = "neutral" | "quiet" | "outlined";

interface BadgeProps extends Omit<HTMLAttributes<HTMLSpanElement>, "className"> {
  /**
   * `neutral` (default) for a fact about the row ("Dieser Browser"); `quiet` for a count or a
   * state that is not the point of the row; `outlined` for a state on a card's title line.
   */
  tone?: BadgeTone;
  icon?: IconName | undefined;
  className?: string | undefined;
  children: ReactNode;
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
