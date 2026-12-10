import "./progress.css";

export interface ProgressProps {
  /** How far, from 0 to `max`; left out while it is not known yet (the bar then has no value). */
  value?: number | undefined;
  max?: number;
  /** The bar's name ("Downloading 0.8.7"); a bar alone says nothing. */
  label: string;
  /** Further classes for the place it sits in (layout only). */
  className?: string | undefined;
}

/**
 * How far a long task has come (board KitCss087, frame 8): the browser's own `<progress>`, so
 * screen readers read its value, drawn as a thin neutral bar in a pill. Never an accent fill.
 */
export function Progress({ value, max = 100, label, className }: ProgressProps) {
  return (
    <progress
      className={className === undefined ? "progress" : `progress ${className}`}
      aria-label={label}
      max={max}
      value={value}
    />
  );
}
