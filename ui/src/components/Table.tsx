import {
  createContext,
  type HTMLAttributes,
  type ReactNode,
  type TdHTMLAttributes,
  type ThHTMLAttributes,
  use,
} from "react";
import { Icon } from "./Icon";
import { STACK_ROLES } from "./stackTable";
import "./table.css";

/** How a table sits on a phone: its rows stack into small cards of lines. */
interface TableLook {
  stack: boolean;
}

const TableContext = createContext<TableLook>({ stack: false });

/** The roles a part of a stacking table spells out, and none for a plain one. */
function roles<K extends keyof typeof STACK_ROLES>(look: TableLook, part: K) {
  return look.stack ? STACK_ROLES[part] : {};
}

function join(...parts: (string | false | null | undefined)[]): string {
  return parts.filter((part) => typeof part === "string" && part !== "").join(" ");
}

export interface TableProps extends Omit<HTMLAttributes<HTMLTableElement>, "className"> {
  /**
   * On phones (below 40rem) each row becomes a small card of lines: the first cell, then every
   * other cell after its column's name (`TableCell label`). The table roles are spelled out, so a
   * screen reader still hears rows, columns and headers once the display changes.
   */
  stack?: boolean;
  /** Rows at the control height with less padding, for tables inside panels and dialogs. */
  compact?: boolean;
  /** Further classes for the place the table sits in (layout only). */
  className?: string | undefined;
  children: ReactNode;
}

/**
 * A list as a table in the kit's look (board KitCss087, frame 8): one hairline frame with soft
 * corners on the raised surface, a quiet header row, rows with hairlines between them and a
 * neutral tint on hover. Built from `TableHead`, `TableBody`, `TableRow`, `TableHeader` and
 * `TableCell`; a header takes `sort` to sort by its column.
 */
export function Table({
  stack = false,
  compact = false,
  className,
  children,
  ...rest
}: TableProps) {
  const look = { stack };
  return (
    <TableContext value={look}>
      <table
        className={join("table", stack && "table--stack", compact && "table--compact", className)}
        {...roles(look, "table")}
        {...rest}
      >
        {children}
      </table>
    </TableContext>
  );
}

/** The header row group. */
export function TableHead({ children }: { children: ReactNode }) {
  return <thead {...roles(use(TableContext), "rowgroup")}>{children}</thead>;
}

/** The body row group. */
export function TableBody({ children }: { children: ReactNode }) {
  return <tbody {...roles(use(TableContext), "rowgroup")}>{children}</tbody>;
}

export type TableRowProps = Omit<HTMLAttributes<HTMLTableRowElement>, "className">;

/** One row. */
export function TableRow({ children, ...rest }: TableRowProps) {
  return (
    <tr {...roles(use(TableContext), "row")} {...rest}>
      {children}
    </tr>
  );
}

/** Which way a column is sorted; `none` for a column that can be sorted but is not. */
export type TableSort = "ascending" | "descending" | "none";

export interface TableHeaderProps
  extends Omit<ThHTMLAttributes<HTMLTableCellElement>, "className" | "scope"> {
  /**
   * The column can be sorted: the header becomes a button that calls `onSort`, and the column
   * announces how it is sorted (`aria-sort`); an arrow shows it next to the name.
   */
  sort?: TableSort | undefined;
  onSort?: (() => void) | undefined;
  /** The column of row actions: its cells align at the end. */
  actions?: boolean;
  children?: ReactNode;
}

/** A column header (`scope="col"`). Without visible text it needs a visually hidden name. */
export function TableHeader({
  sort,
  onSort,
  actions = false,
  children,
  ...rest
}: TableHeaderProps) {
  const look = use(TableContext);
  const sortable = sort !== undefined && onSort !== undefined;
  return (
    <th
      scope="col"
      className={actions ? "table__actions" : undefined}
      aria-sort={sortable && sort !== "none" ? sort : undefined}
      {...roles(look, "columnheader")}
      {...rest}
    >
      {sortable ? (
        <button type="button" className="table__sort" onClick={onSort}>
          {children}
          {sort === "none" ? null : <Icon name={sort === "descending" ? "arrowDown" : "arrowUp"} />}
        </button>
      ) : (
        children
      )}
    </th>
  );
}

export interface TableCellProps extends Omit<TdHTMLAttributes<HTMLTableCellElement>, "className"> {
  /**
   * The column's name, shown before the value when a stacking table stacks on a phone. Leave it
   * out on the first cell (the row's name) and on the actions.
   */
  label?: string | undefined;
  /** Secondary text: muted. */
  muted?: boolean;
  /** The row's actions: at the end, on one line. */
  actions?: boolean;
  /** A value that may be empty: a stacked row leaves no empty line for it. */
  optional?: boolean;
  children?: ReactNode;
}

/** One cell. */
export function TableCell({
  label,
  muted = false,
  actions = false,
  optional = false,
  children,
  ...rest
}: TableCellProps) {
  const look = use(TableContext);
  const classes = join(
    muted && "table__muted",
    actions && "table__actions",
    optional && "table__optional",
  );
  return (
    <td
      className={classes === "" ? undefined : classes}
      data-label={look.stack ? label : undefined}
      {...roles(look, "cell")}
      {...rest}
    >
      {children}
    </td>
  );
}
