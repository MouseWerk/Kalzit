import {
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useRef,
} from "react";

export interface CheckboxProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "className" | "children"> {
  /**
   * The words beside the box; a click on them toggles it. Left out only where the box stands
   * alone (a table's row choice): then it needs an `aria-label` or `aria-labelledby`.
   */
  label?: ReactNode;
  /** A quieter line under the label, read with the box as its description. */
  description?: ReactNode;
  /** Some but not all of what it stands for are chosen (a "choose all" box over a list). */
  indeterminate?: boolean | undefined;
  /** Further classes for the place it sits in (layout only, never a new look). */
  className?: string | undefined;
  ref?: Ref<HTMLInputElement>;
}

/**
 * A check box: the system's box in the text color, never the accent, with its label as the
 * pointer target (at least 24 px high) and an optional description under it. One native
 * `input type="checkbox"` for the keyboard and screen readers; `onChange` is the input's own.
 * An on/off setting that applies at once is a switch, not this.
 */
export function Checkbox({
  label,
  description,
  indeterminate = false,
  className,
  id: givenId,
  ref,
  "aria-describedby": describedBy,
  ...rest
}: CheckboxProps) {
  const generated = useId();
  const id = givenId ?? generated;
  const descriptionId = `${id}-description`;
  const own = useRef<HTMLInputElement | null>(null);
  // `indeterminate` exists only as a property of the element, never as an attribute.
  useEffect(() => {
    if (own.current !== null) {
      own.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);
  const hasDescription = description !== undefined && description !== null && description !== false;
  const described = [describedBy, hasDescription ? descriptionId : null].filter(Boolean).join(" ");

  const box = (
    <input
      ref={(element) => {
        own.current = element;
        if (typeof ref === "function") {
          ref(element);
        } else if (ref !== undefined && ref !== null) {
          ref.current = element;
        }
      }}
      type="checkbox"
      id={id}
      className={label === undefined ? withClass("checkbox__box", className) : "checkbox__box"}
      aria-describedby={described === "" ? undefined : described}
      {...rest}
    />
  );
  if (label === undefined) {
    return box;
  }
  const labelled = (
    <label className={hasDescription ? "checkbox" : withClass("checkbox", className)} htmlFor={id}>
      {box}
      <span className="checkbox__label">{label}</span>
    </label>
  );
  if (!hasDescription) {
    return labelled;
  }
  // The description stays outside the label: the box is named by its label alone and described
  // by this line.
  return (
    <div className={withClass("checkbox-field", className)}>
      {labelled}
      <span className="checkbox__description" id={descriptionId}>
        {description}
      </span>
    </div>
  );
}

function withClass(base: string, extra: string | undefined): string {
  return extra === undefined || extra === "" ? base : `${base} ${extra}`;
}
