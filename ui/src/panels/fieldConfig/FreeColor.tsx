import { type HTMLAttributes, type ReactNode, type SVGAttributes, useRef } from "react";
import { useStyleVars } from "../styleVars";
import { freeColorVars } from "./seriesColor";
import "../panels.css";

/**
 * Elements that carry a free colour for the `series-free` class inside them (or on them): the
 * colour, its tint and the text on it as custom properties, set through the CSSOM, since the
 * content security policy allows no style attribute. Other colours come from their class alone
 * and set nothing.
 */

/** An SVG group with a free colour. */
export function FreeColorGroup({
  freeColor,
  children,
  ...props
}: { freeColor: string | null | undefined; children?: ReactNode } & SVGAttributes<SVGGElement>) {
  const ref = useRef<SVGGElement>(null);
  useStyleVars(ref, freeColorVars(freeColor));
  return (
    <g ref={ref} {...props}>
      {children}
    </g>
  );
}

/** A list item with a free colour. */
export function FreeColorItem({
  freeColor,
  children,
  ...props
}: { freeColor: string | null | undefined; children?: ReactNode } & HTMLAttributes<HTMLLIElement>) {
  const ref = useRef<HTMLLIElement>(null);
  useStyleVars(ref, freeColorVars(freeColor));
  return (
    <li ref={ref} {...props}>
      {children}
    </li>
  );
}
