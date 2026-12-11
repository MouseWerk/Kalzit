import {
  createContext,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  use,
  useId,
} from "react";
import { Icon } from "./Icon";

/** What a field hands to its control: the id its label points at, and the texts that describe it. */
export interface FieldControlProps {
  id: string;
  "aria-describedby"?: string | undefined;
  "aria-invalid"?: true | undefined;
  "aria-required"?: true | undefined;
}

const FieldContext = createContext<FieldControlProps | null>(null);

/**
 * The props a control inside a `<Field>` needs: its id (the label's `htmlFor`), and the hint and
 * error as its description. Outside a field it returns nothing. `Input`, `Textarea` and
 * `NativeSelect` use it; another control (the kit's `Select`, a code editor) spreads it itself.
 */
export function useFieldControl(): FieldControlProps | null {
  return use(FieldContext);
}

/**
 * The id of a control. Inside a field it is always the field's, so the label stays wired to it:
 * an id goes on the `<Field>`, never on its control. Outside a field the control's own.
 */
export function controlId(
  field: FieldControlProps | null,
  own: string | undefined,
): string | undefined {
  if (field === null) {
    return own;
  }
  if (
    own !== undefined &&
    own !== field.id &&
    import.meta.env.DEV &&
    import.meta.env.MODE !== "test"
  ) {
    // biome-ignore lint/suspicious/noConsole: a note for developers only, never in a build
    console.warn(
      `A control inside a Field has its own id "${own}"; put the id on the Field instead.`,
    );
  }
  return field.id;
}

/** Joins the field's description with one the control brings itself. */
function describedBy(field: FieldControlProps | null, own: string | undefined): string | undefined {
  const joined = [field?.["aria-describedby"], own].filter(Boolean).join(" ");
  return joined === "" ? undefined : joined;
}

/**
 * What a control of the kit carries: the field's wiring, then its own attributes, then the id,
 * the class (`base` plus its own) and the description joined from both.
 */
function controlProps<T extends { "aria-describedby"?: string | undefined }>(
  field: FieldControlProps | null,
  rest: T,
  base: string,
  className: string | undefined,
  id: string | undefined,
) {
  return {
    ...field,
    ...rest,
    id: controlId(field, id),
    className: className === undefined ? base : `${base} ${className}`,
    "aria-describedby": describedBy(field, rest["aria-describedby"]),
  };
}

export interface FieldProps {
  label: ReactNode;
  /**
   * Shown under the control, before any error, so rules are known before the first attempt; under
   * the control, so fields with and without a hint keep their controls on one line side by side.
   */
  hint?: ReactNode;
  /** What is wrong with the value; marks the control invalid. */
  error?: ReactNode;
  /** The value is needed: announced with the control (`aria-required`). */
  required?: boolean;
  /**
   * The field shows a value instead of a control (an address that cannot be changed here): the
   * label names the group, the hint describes it.
   */
  readOnlyValue?: boolean;
  /** Further classes for the place the field sits in (layout only). */
  className?: string | undefined;
  /**
   * The id of the control; generated when left out. It goes here, not on the control: inside a
   * field the control always takes the field's id, so the label points at it.
   */
  id?: string | undefined;
  children: ReactNode;
}

/**
 * Label, control, hint and error, wired for assistive technology: the label names the control,
 * and the error and the hint are read with it when it receives focus. The control is a child
 * that reads the field through `useFieldControl` (`Input`, `Textarea`, `NativeSelect`, `Select`).
 */
export function Field({
  label,
  hint,
  error,
  required = false,
  readOnlyValue = false,
  className,
  id: givenId,
  children,
}: FieldProps) {
  const generated = useId();
  const id = givenId ?? generated;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const labelId = `${id}-label`;
  const hasHint = hint !== undefined && hint !== null && hint !== false;
  const hasError = error !== undefined && error !== null && error !== false;
  const description = [hasError ? errorId : null, hasHint ? hintId : null]
    .filter((part) => part !== null)
    .join(" ");
  const classes = className === undefined ? "field" : `field ${className}`;
  const footer = (
    <>
      {hasHint ? (
        <p className="field__hint" id={hintId}>
          {hint}
        </p>
      ) : null}
      {hasError ? (
        <p className="field__error" id={errorId}>
          <Icon name="alert" />
          <span>{error}</span>
        </p>
      ) : null}
    </>
  );

  if (readOnlyValue) {
    return (
      // biome-ignore lint/a11y/useSemanticElements: a fieldset groups controls; this names a value that has none.
      <div
        className={classes}
        role="group"
        aria-labelledby={labelId}
        aria-describedby={description === "" ? undefined : description}
      >
        <span className="field__label" id={labelId}>
          {label}
        </span>
        {children}
        {footer}
      </div>
    );
  }

  const control: FieldControlProps = {
    id,
    "aria-describedby": description === "" ? undefined : description,
    "aria-invalid": hasError ? true : undefined,
    "aria-required": required ? true : undefined,
  };
  return (
    <div className={classes}>
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <FieldContext value={control}>{children}</FieldContext>
      {footer}
    </div>
  );
}

/**
 * A hint line under a control or a group, in the field's look, for a control the field cannot
 * wrap (a row of controls, a code editor). Give the control `aria-describedby={id}`.
 */
export function FieldHint({ id, children }: { id?: string | undefined; children: ReactNode }) {
  return (
    <p className="field__hint" id={id}>
      {children}
    </p>
  );
}

/**
 * An error line in the field's look: the alert icon and the words. Announced at once (`alert`)
 * unless `announce` is off (an error that stands from the start, such as a failed load). Give the
 * control or group it belongs to `aria-describedby={id}`; a whole page's or form's problem is a
 * `FormAlert`, not this.
 */
export function FieldError({
  id,
  announce = true,
  children,
}: {
  id?: string | undefined;
  announce?: boolean;
  children: ReactNode;
}) {
  return (
    <p className="field__error" id={id} role={announce ? "alert" : undefined}>
      <Icon name="alert" />
      <span>{children}</span>
    </p>
  );
}

export interface FieldGroupProps {
  /** The group's name: the fieldset's legend, in the label's look. */
  label: ReactNode;
  /** Shown under the controls, before any error. */
  hint?: ReactNode;
  /** What is wrong with the group as a whole (two rows that clash, nothing chosen). */
  error?: ReactNode;
  /** Further classes for the place the group sits in and its rows' layout. */
  className?: string | undefined;
  /** The id base for the hint and the error; generated when left out. */
  id?: string | undefined;
  children: ReactNode;
}

/**
 * A field of several controls (label rows, a list of checkboxes, a time and its unit): a
 * fieldset without a frame whose legend names the group, with a hint and an error under it, both
 * describing the group. Each control inside still has its own name.
 */
export function FieldGroup({
  label,
  hint,
  error,
  className,
  id: givenId,
  children,
}: FieldGroupProps) {
  const generated = useId();
  const id = givenId ?? generated;
  const hasHint = hint !== undefined && hint !== null && hint !== false;
  const hasError = error !== undefined && error !== null && error !== false;
  const description = [hasError ? `${id}-error` : null, hasHint ? `${id}-hint` : null]
    .filter((part) => part !== null)
    .join(" ");
  return (
    <fieldset
      className={className === undefined ? "field field--group" : `field field--group ${className}`}
      aria-describedby={description === "" ? undefined : description}
      aria-invalid={hasError ? true : undefined}
    >
      <legend className="field__label">{label}</legend>
      {children}
      {hasHint ? <FieldHint id={`${id}-hint`}>{hint}</FieldHint> : null}
      {hasError ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
    </fieldset>
  );
}

type Without<T> = Omit<T, "className" | "id">;

export interface InputProps extends Without<InputHTMLAttributes<HTMLInputElement>> {
  /** Code, addresses and keys: the monospaced font, without ligatures. */
  mono?: boolean;
  className?: string | undefined;
  id?: string | undefined;
  ref?: Ref<HTMLInputElement> | undefined;
}

/** A text input in the kit's look; inside a `<Field>` it is labelled and described by it. */
export function Input({ mono = false, className, id, ref, ...rest }: InputProps) {
  const base = mono ? "input input--mono" : "input";
  return <input ref={ref} {...controlProps(useFieldControl(), rest, base, className, id)} />;
}

export interface TextareaProps extends Without<TextareaHTMLAttributes<HTMLTextAreaElement>> {
  mono?: boolean;
  className?: string | undefined;
  id?: string | undefined;
  ref?: Ref<HTMLTextAreaElement> | undefined;
}

/** A multi-line text input in the kit's look. */
export function Textarea({ mono = false, className, id, ref, ...rest }: TextareaProps) {
  const base = mono ? "input input--mono" : "input";
  return <textarea ref={ref} {...controlProps(useFieldControl(), rest, base, className, id)} />;
}

export interface NativeSelectProps extends Without<SelectHTMLAttributes<HTMLSelectElement>> {
  className?: string | undefined;
  id?: string | undefined;
  ref?: Ref<HTMLSelectElement> | undefined;
}

/**
 * The browser's own select in the kit's look, for short fixed lists where the system's list is
 * wanted (a page size); longer or searchable lists use the kit's `Select`.
 */
export function NativeSelect({ className, id, ref, ...rest }: NativeSelectProps) {
  return <select ref={ref} {...controlProps(useFieldControl(), rest, "select", className, id)} />;
}
