import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { List, Row, useRowKeys } from "./List";

function Sessions({ names }: { names: string[] }) {
  const keys = useRowKeys(names.length);
  return (
    <List label="Sitzungen" {...keys.listProps}>
      {names.map((name, index) => (
        <Row
          key={name}
          {...keys.rowProps(index)}
          title={name}
          meta="Zuletzt aktiv heute"
          actions={<Button size="small">Abmelden</Button>}
        />
      ))}
    </List>
  );
}

describe("List and Row", () => {
  it("is a named list of records with title, meta and actions", () => {
    render(<Sessions names={["Firefox", "Chrome"]} />);
    const list = screen.getByRole("list", { name: "Sitzungen" });
    const rows = screen.getAllByRole("listitem");
    expect(list.className).toBe("list");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.className).toBe("list__row");
    expect(rows[0]?.querySelector(".list__title")?.textContent).toBe("Firefox");
    expect(rows[0]?.querySelector(".list__meta")?.textContent).toBe("Zuletzt aktiv heute");
    expect(rows[0]?.querySelector(".list__actions button")?.textContent).toBe("Abmelden");
  });

  it("puts one row in the tab order and moves with the arrow keys, Home and End", async () => {
    const user = userEvent.setup();
    render(<Sessions names={["A", "B", "C"]} />);
    const rows = screen.getAllByRole("listitem");
    expect(rows.map((row) => row.tabIndex)).toEqual([0, -1, -1]);
    await user.tab();
    expect(document.activeElement).toBe(rows[0]);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(rows[1]);
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(rows[2]);
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(rows[0]);
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(rows[0]);
    // The row that had focus last is the one Tab comes back to.
    await user.keyboard("{ArrowDown}");
    expect(rows.map((row) => row.tabIndex)).toEqual([-1, 0, -1]);
  });

  it("takes the hover tint only when the row is a link or button as a whole", () => {
    render(
      <List>
        <Row title="Eintrag" />
        <Row title="Verwaltung" interactive />
        <Row title="Gefunden" found density="comfortable" />
      </List>,
    );
    const [record, link, found] = screen.getAllByRole("listitem");
    expect(record?.className).toBe("list__row");
    expect(link?.className).toBe("list__row list__row--interactive");
    expect(found?.className).toBe("list__row list__row--comfortable list__row--found");
  });

  it("renders a heading as the title where rows are the sections of a card", () => {
    render(
      <List flush>
        <Row title="Passkeys" titleAs="h4" leading={<Badge>2</Badge>}>
          <p>Weitere Angaben</p>
        </Row>
      </List>,
    );
    expect(screen.getByRole("heading", { level: 4, name: "Passkeys" })).toBeTruthy();
    expect(screen.getByRole("list").className).toBe("list list--flush");
    expect(screen.getByText("Weitere Angaben")).toBeTruthy();
  });
});
