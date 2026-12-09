import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  type TableSort,
} from "./Table";

function People({
  stack = false,
  compact = false,
  sort,
  onSort,
}: {
  stack?: boolean;
  compact?: boolean;
  sort?: TableSort;
  onSort?: () => void;
}) {
  return (
    <Table stack={stack} compact={compact} aria-label="Mitglieder">
      <TableHead>
        <TableRow>
          <TableHeader sort={sort} onSort={onSort}>
            Name
          </TableHeader>
          <TableHeader>Rolle</TableHeader>
          <TableHeader>
            <span className="visually-hidden">Aktionen</span>
          </TableHeader>
        </TableRow>
      </TableHead>
      <TableBody>
        <TableRow>
          <TableCell>Mira Hansen</TableCell>
          <TableCell label="Rolle" muted>
            Admin
          </TableCell>
          <TableCell actions>
            <button type="button">Entfernen</button>
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>
  );
}

describe("Table", () => {
  it("is a named table with column headers and cells", () => {
    render(<People />);
    const table = screen.getByRole("table", { name: "Mitglieder" });
    expect(table.className).toBe("table");
    expect(within(table).getAllByRole("columnheader")).toHaveLength(3);
    expect(within(table).getAllByRole("columnheader")[0]?.getAttribute("scope")).toBe("col");
    expect(within(table).getByRole("cell", { name: "Admin" }).className).toBe("table__muted");
    expect(within(table).getByRole("button", { name: "Entfernen" }).closest("td")?.className).toBe(
      "table__actions",
    );
  });

  it("spells out its roles and labels its cells only where it stacks on a phone", () => {
    const { unmount } = render(<People />);
    let table = screen.getByRole("table");
    expect(table.getAttribute("role")).toBeNull();
    expect(table.querySelector("[data-label]")).toBeNull();
    unmount();

    render(<People stack />);
    table = screen.getByRole("table");
    expect(table.className).toBe("table table--stack");
    expect(table.getAttribute("role")).toBe("table");
    expect(table.querySelector("thead")?.getAttribute("role")).toBe("rowgroup");
    expect(table.querySelector("tr")?.getAttribute("role")).toBe("row");
    expect(table.querySelector("th")?.getAttribute("role")).toBe("columnheader");
    const cells = [...table.querySelectorAll("td")];
    expect(cells.map((cell) => cell.getAttribute("role"))).toEqual(["cell", "cell", "cell"]);
    // The column's name goes on the cells after the first, never on the name or the actions.
    expect(cells.map((cell) => cell.getAttribute("data-label"))).toEqual([null, "Rolle", null]);
  });

  it("has a compact size", () => {
    render(<People compact />);
    expect(screen.getByRole("table").className).toBe("table table--compact");
  });

  it("sorts by a column: its header is a button, and the column says how it is sorted", async () => {
    const user = userEvent.setup();
    const onSort = vi.fn();
    const { rerender } = render(<People sort="ascending" onSort={onSort} />);
    const header = screen.getByRole("columnheader", { name: "Name" });
    expect(header.getAttribute("aria-sort")).toBe("ascending");
    await user.click(within(header).getByRole("button", { name: "Name" }));
    expect(onSort).toHaveBeenCalledTimes(1);

    rerender(<People sort="descending" onSort={onSort} />);
    expect(header.getAttribute("aria-sort")).toBe("descending");

    // Sortable, but not the column the list is sorted by: no order to announce, no arrow.
    rerender(<People sort="none" onSort={onSort} />);
    expect(header.getAttribute("aria-sort")).toBeNull();
    expect(header.querySelector(".icon")).toBeNull();
    // Without a handler a header is plain text.
    expect(screen.getByRole("columnheader", { name: "Rolle" }).querySelector("button")).toBeNull();
  });
});
