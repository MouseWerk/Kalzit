import { type ReactNode, useId } from "react";
import { Icon } from "./Icon";
import { Select } from "./Select";
import "./listToolbar.css";

/**
 * The row above a list that searches, filters and sorts it (listToolbar.css), after the data
 * source list: the search field first, then selects with their label inside the frame
 * (`LabelledSelect`), then what acts on the whole list at the end (`ListToolbarEnd`). The row
 * wraps as a whole on narrow screens; on a phone the search takes the whole width.
 */
export function ListToolbar({
  label,
  className,
  children,
}: {
  /** Names the row for screen readers (a group) where the heading above does not. */
  label?: string | undefined;
  /** Further classes for the place it sits in (layout only, never a new look). */
  className?: string | undefined;
  children: ReactNode;
}) {
  const classes = className === undefined ? "list-toolbar" : `list-toolbar ${className}`;
  if (label === undefined) {
    return <div className={classes}>{children}</div>;
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: a row of controls named as a group, not a form's field set
    <div className={classes} role="group" aria-label={label}>
      {children}
    </div>
  );
}

/** The search field of a list: a magnifier in the field, its label for screen readers only. */
export function ListSearch({
  label,
  value,
  onChange,
  placeholder,
  id,
}: {
  /** What it searches ("Name oder Art suchen"); also the placeholder unless one is given. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string | undefined;
  id?: string | undefined;
}) {
  const generated = useId();
  const fieldId = id ?? generated;
  return (
    <div className="list-toolbar__search">
      <Icon name="search" />
      <label className="visually-hidden" htmlFor={fieldId}>
        {label}
      </label>
      <input
        id={fieldId}
        type="search"
        className="input list-toolbar__search-input"
        placeholder={placeholder ?? label}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </div>
  );
}

/**
 * A select with its label inside the same frame ("Sortieren | Name A–Z"): the label in the muted
 * text color, a hairline, then the kit's `Select` without a frame of its own.
 */
export function LabelledSelect({
  label,
  value,
  onChange,
  id,
  className,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  id?: string | undefined;
  /** Further classes for the place it sits in (layout only, never a new look). */
  className?: string | undefined;
  /** `<option>` elements, as for the kit's `Select`. */
  children: ReactNode;
}) {
  const generated = useId();
  const selectId = id ?? generated;
  return (
    <div className={className === undefined ? "labelled-select" : `labelled-select ${className}`}>
      <label className="labelled-select__label" htmlFor={selectId}>
        {label}
      </label>
      <Select id={selectId} className="labelled-select__select" value={value} onChange={onChange}>
        {children}
      </Select>
    </div>
  );
}

/** What acts on the whole list (test all, export): at the end of the row. */
export function ListToolbarEnd({ children }: { children: ReactNode }) {
  return <div className="list-toolbar__end">{children}</div>;
}
