import type { HTMLAttributes, ReactNode } from "react";

interface HintProps extends Omit<HTMLAttributes<HTMLParagraphElement>, "className"> {
  className?: string | undefined;
  children?: ReactNode;
}

/**
 * Muted, smaller text: a short explanation under a group of controls, a note in a dialog, an empty
 * list's line. A field's own hint goes in `<Field hint>`, which wires it to the control; give a
 * Hint an `id` where a control outside a Field points at it with `aria-describedby`.
 */
export function Hint({ className, children, ...rest }: HintProps) {
  return (
    <p className={className === undefined ? "hint" : `hint ${className}`} {...rest}>
      {children}
    </p>
  );
}
