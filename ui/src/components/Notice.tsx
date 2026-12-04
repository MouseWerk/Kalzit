import type { HTMLAttributes, ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

export type NoticeTone = "info" | "danger";

export interface NoticeProps extends Omit<HTMLAttributes<HTMLDivElement>, "className"> {
  /** `danger` for an error or a risk: the danger tint and its icon in the danger tone. */
  tone?: NoticeTone;
  /** The icon before the text: `info` or, for `danger`, `alert` unless given; `null` for none. */
  icon?: IconName | null;
  /** The icon plays its motion once (a check after a change the person made). */
  playIcon?: boolean;
  /** Buttons at the end (Undo, Dismiss); they wrap under the text when the notice is narrow. */
  actions?: ReactNode;
  className?: string | undefined;
  children: ReactNode;
}

/**
 * A notice: a tinted fill with an icon, never a colored frame or a bar. It is no live region by
 * itself; a message that appears while the page is open goes into a region that already exists
 * (`FormAlert`, `role="status"` on a wrapper that stays mounted), or passes `role` here when the
 * notice is mounted together with the page.
 */
export function Notice({
  tone = "info",
  icon,
  playIcon = false,
  actions,
  className,
  children,
  ...rest
}: NoticeProps) {
  const shown = icon === undefined ? (tone === "danger" ? "alert" : "info") : icon;
  const classes = [
    "notice",
    tone === "danger" ? "notice--danger" : null,
    actions === undefined ? null : "notice--actions",
    className ?? null,
  ]
    .filter((part) => part !== null)
    .join(" ");
  return (
    <div className={classes} {...rest}>
      {shown === null ? null : <Icon name={shown} play={playIcon} />}
      <div className="notice__body">{children}</div>
      {actions}
    </div>
  );
}
