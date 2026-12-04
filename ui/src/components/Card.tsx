import { type HTMLAttributes, type ReactNode, type Ref, useId } from "react";

interface CardProps extends Omit<HTMLAttributes<HTMLElement>, "className" | "title"> {
  /** The title line; with it the card is a labelled section. */
  title?: ReactNode;
  /** The heading level of the title within the page. */
  titleAs?: "h2" | "h3" | "h4";
  /** At the end of the title line: a badge with the state, or an action. */
  headerEnd?: ReactNode;
  /** Content straight in the card gets the card's inset; rows bring their own. */
  padded?: boolean;
  className?: string | undefined;
  ref?: Ref<HTMLElement>;
  children?: ReactNode;
}

/**
 * A raised, framed box for a group of settings, rows or facts. With a title, or named with
 * `aria-labelledby` or `aria-label`, it is a `section`; otherwise a plain `div`.
 */
export function Card({
  title,
  titleAs: Title = "h3",
  headerEnd,
  padded = false,
  className,
  ref,
  children,
  id,
  ...rest
}: CardProps) {
  const titleId = useId();
  const classes = ["card", padded ? "card--padded" : null, className ?? null]
    .filter((part) => part !== null)
    .join(" ");
  if (title === undefined) {
    // Named by a heading of its own content or a label: still a section of the page.
    if (rest["aria-labelledby"] !== undefined || rest["aria-label"] !== undefined) {
      return (
        <section ref={ref} id={id} className={classes} {...rest}>
          {children}
        </section>
      );
    }
    return (
      <div ref={ref as Ref<HTMLDivElement>} id={id} className={classes} {...rest}>
        {children}
      </div>
    );
  }
  return (
    <section ref={ref} id={id} className={classes} aria-labelledby={titleId} {...rest}>
      <div className="card__head">
        <Title className="card__title" id={titleId}>
          {title}
        </Title>
        {headerEnd}
      </div>
      {children}
    </section>
  );
}
