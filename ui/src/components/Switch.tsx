import type { InputHTMLAttributes, Ref } from "react";

export interface SwitchProps
  extends Omit<
    InputHTMLAttributes<HTMLInputElement>,
    "type" | "role" | "className" | "children" | "checked" | "defaultChecked"
  > {
  /** Whether it is on. */
  checked: boolean;
  /** Further classes for the place it sits in (layout only, never a new look). */
  className?: string | undefined;
  ref?: Ref<HTMLInputElement>;
}

/**
 * An on/off setting that applies at once (switch.css): a pill with a knob, one native
 * `input type="checkbox"` with `role="switch"` for the keyboard and screen readers. It has no
 * words of its own; name it with `aria-label` or `aria-labelledby` (the row's label). A choice
 * that is only applied with a form's Save is a `Checkbox`, not this.
 */
export function Switch({ checked, className, ref, ...rest }: SwitchProps) {
  return (
    <input
      ref={ref}
      type="checkbox"
      role="switch"
      className={
        className === undefined || className === ""
          ? "settings-switch"
          : `settings-switch ${className}`
      }
      checked={checked}
      aria-checked={checked}
      {...rest}
    />
  );
}
