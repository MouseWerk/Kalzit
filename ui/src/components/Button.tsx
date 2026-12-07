import type { AnchorHTMLAttributes, ButtonHTMLAttributes, MouseEvent, ReactNode, Ref } from "react";
import { Icon, type IconName } from "./Icon";

/**
 * The look of a button (components/button.css):
 * - `primary`: the one main action of a form or dialog, filled with the accent.
 * - `secondary`: every other action, raised with a frame.
 * - `ghost`: quiet actions in rows, cards and toolbars, no fill until hovered.
 * - `danger`: deletes or discards, the danger tint as a fill.
 * - `ghost-danger`: a quiet delete or revoke in a row, its word in the danger tone.
 * - `link`: reads as a link inside running text or a notice ("Warum?", "Rückgängig").
 */
export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "ghost-danger" | "link";

export type ButtonSize = "medium" | "small";

export interface ButtonLook {
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  /** As wide as its container (the actions of the pages before the app, phone layouts). */
  block?: boolean | undefined;
  /** Further classes for the place it sits in (layout only, never a new look). */
  className?: string | undefined;
}

/**
 * The classes for a button's look. For elements the kit does not render itself, such as a
 * router `<Link>` that looks like a button; everything else uses `<Button>` or `<LinkButton>`.
 */
export function buttonClass({
  variant = "secondary",
  size = "medium",
  block = false,
  className,
}: ButtonLook = {}): string {
  const classes =
    variant === "link"
      ? ["link-button"]
      : [
          "button",
          variant === "ghost-danger" ? "button--ghost button--ghost-danger" : `button--${variant}`,
          size === "small" ? "button--small" : null,
          block ? "button--block" : null,
        ];
  if (className !== undefined && className !== "") {
    classes.push(className);
  }
  return classes.filter((part) => part !== null).join(" ");
}

interface ContentProps {
  /** An icon before the text. */
  icon?: IconName | undefined;
  /** An icon after the text, such as the chevron of a menu named in words. */
  iconEnd?: IconName | undefined;
  /** The leading icon plays its motion once: a change of state the person just caused. */
  playIcon?: boolean | undefined;
  children?: ReactNode;
}

function Content({
  icon,
  iconEnd,
  playIcon = false,
  children,
  loading,
}: ContentProps & { loading: boolean }) {
  // While busy the leading icon turns into the refresh icon, which spins (components.css).
  const lead = loading ? "refresh" : icon;
  return (
    <>
      {lead === undefined ? null : <Icon name={lead} play={playIcon && !loading} />}
      {children}
      {iconEnd === undefined ? null : <Icon name={iconEnd} />}
    </>
  );
}

export interface ButtonProps
  extends ButtonLook,
    ContentProps,
    Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "children"> {
  /**
   * Busy with what it started: announced as busy, kept in the tab order, and a click does
   * nothing until it is done. The leading icon spins in the meantime.
   */
  loading?: boolean | undefined;
  ref?: Ref<HTMLButtonElement>;
}

/**
 * A button in one of the kit's looks. It is `type="button"` unless a form asks for `submit`, so
 * a button in a form never submits it by accident.
 */
export function Button({
  variant,
  size,
  block,
  className,
  icon,
  iconEnd,
  playIcon,
  loading = false,
  children,
  type = "button",
  onClick,
  ref,
  ...rest
}: ButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      className={buttonClass({ variant, size, block, className })}
      // The label stays on one line and inside the button (e2e/support/layout-rules.ts).
      data-layout="one-line"
      {...rest}
      {...(loading ? { "aria-busy": true, "aria-disabled": true } : {})}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        if (loading) {
          // A submit button must not submit its form a second time either.
          event.preventDefault();
          return;
        }
        onClick?.(event);
      }}
    >
      <Content icon={icon} iconEnd={iconEnd} playIcon={playIcon} loading={loading}>
        {children}
      </Content>
    </button>
  );
}

export interface LinkButtonProps
  extends ButtonLook,
    ContentProps,
    Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "className" | "children"> {
  href: string;
  ref?: Ref<HTMLAnchorElement>;
}

/**
 * A link that looks like a button: it goes somewhere (a download, another site) instead of
 * doing something. Links inside the app use the router's `<Link>` with `buttonClass`.
 */
export function LinkButton({
  variant,
  size,
  block,
  className,
  icon,
  iconEnd,
  playIcon,
  children,
  ref,
  ...rest
}: LinkButtonProps) {
  return (
    <a
      ref={ref}
      className={buttonClass({ variant, size, block, className })}
      data-layout="one-line"
      {...rest}
    >
      <Content icon={icon} iconEnd={iconEnd} playIcon={playIcon} loading={false}>
        {children}
      </Content>
    </a>
  );
}
