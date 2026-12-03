import type { InputHTMLAttributes, Ref } from "react";
import { Field, Input } from "./Field";

type NativeInputProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "id" | "value" | "onChange" | "aria-invalid" | "aria-describedby" | "className"
>;

interface TextFieldProps extends NativeInputProps {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  /**
   * Shown under the input, before any error, so rules are known before the first attempt; under
   * the input, so fields with and without a hint keep their inputs on one line side by side.
   */
  hint?: string | undefined;
  error?: string | undefined;
  mono?: boolean;
  ref?: Ref<HTMLInputElement>;
}

/**
 * A labelled input: a `<Field>` around an `<Input>`. Hint and error are linked through
 * aria-describedby, so a screen reader reads the rule and the problem together with the field
 * when it receives focus.
 */
export function TextField({
  label,
  value,
  onValueChange,
  hint,
  error,
  mono = false,
  ref,
  ...inputProps
}: TextFieldProps) {
  return (
    <Field label={label} hint={hint} error={error}>
      <Input
        {...inputProps}
        ref={ref}
        mono={mono}
        value={value}
        onChange={(event) => onValueChange(event.currentTarget.value)}
      />
    </Field>
  );
}
