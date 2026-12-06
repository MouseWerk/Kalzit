import { type HTMLAttributes, type ReactNode, type Ref, useId } from "react";

interface CardProps extends Omit<HTMLAttributes<HTMLElement>, "className" | "title"> {
  /** The title line; with it the card is a labelled section. */
  title?: ReactNode;
  /** The heading level of the title within the page. */
  titleAs?: "h2" | "h3" | "h4";
  /** At the end of the title line: a badge with the state, or an action. */
  headerEnd?: ReactNode;
  /**
   * A compact search over the card's rows, in the title line before `headerEnd`. On a phone it
   * takes the line under the title, while `headerEnd` stays on the title's line.
   */
  headerSearch?: ReactNode;
  /** Content straight in the card gets the card's inset; rows bring their own. */
  padded?: boolean;
  className?: string | undefined;
  ref?: Ref<HTMLElement>;
  children?: ReactNode;
}

/**
 * Text and controls straight in a card that also holds rows (a `List`): the card's inset, the
 * parts stacked with the kit's gap. A card of content only uses `padded` instead.
 */
export function CardBody({ children }: { children?: ReactNode }) {
  return <div className="card__body">{children}</div>;
}

/** Cards side by side where there is room (at least 24rem each), stacked below that. */
export function CardGrid({ children }: { children?: ReactNode }) {
  return <div className="card-grid">{children}</div>;
}

/**
 * A raised, framed box for a group of settings, rows or facts. With a title, or named with
 * `aria-labelledby` or `aria-label`, it is a `section`; otherwise a plain `div`.
 */
export function Card({
  title,
  titleAs: Title = "h3",
  headerEnd,
  headerSearch,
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
        {headerSearch === undefined || headerSearch === null ? null : (
          <div className="card__search">{headerSearch}</div>
        )}
        {headerEnd}
      </div>
      {children}
    </section>
  );
}
