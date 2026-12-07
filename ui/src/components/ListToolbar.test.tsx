import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { LabelledSelect, ListSearch, ListToolbar, ListToolbarEnd } from "./ListToolbar";

function Harness() {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("name");
  return (
    <>
      <ListToolbar label="Liste filtern">
        <ListSearch label="Name oder Art suchen" value={search} onChange={setSearch} />
        <LabelledSelect label="Sortieren" value={sort} onChange={setSort}>
          <option value="name">Name A–Z</option>
          <option value="changed">Zuletzt geändert</option>
        </LabelledSelect>
        <ListToolbarEnd>
          <button type="button">Alle testen</button>
        </ListToolbarEnd>
      </ListToolbar>
      <output>
        {search}|{sort}
      </output>
    </>
  );
}

describe("ListToolbar", () => {
  it("groups search, labelled selects and the list's actions in one named row", () => {
    render(<Harness />);
    const row = screen.getByRole("group", { name: "Liste filtern" });
    expect(row.classList.contains("list-toolbar")).toBe(true);
    const children = [...row.children].map((child) => child.className);
    expect(children).toEqual(["list-toolbar__search", "labelled-select", "list-toolbar__end"]);
  });

  it("names the search by its label and searches as one types", async () => {
    render(<Harness />);
    const search = screen.getByRole("searchbox", { name: "Name oder Art suchen" });
    expect(search.getAttribute("placeholder")).toBe("Name oder Art suchen");
    await userEvent.type(search, "sql");
    expect(screen.getByRole("status").textContent).toBe("sql|name");
  });

  it("names the select by the label inside its frame and chooses from it", async () => {
    render(<Harness />);
    const select = screen.getByRole("combobox", { name: "Sortieren" });
    expect(select.closest(".labelled-select")).not.toBeNull();
    await userEvent.click(select);
    await userEvent.click(screen.getByRole("option", { name: "Zuletzt geändert" }));
    expect(screen.getByRole("status").textContent).toBe("|changed");
  });

  it("has no group role without a name", () => {
    const { container } = render(
      <ListToolbar>
        <span>x</span>
      </ListToolbar>,
    );
    expect(container.querySelector(".list-toolbar")?.getAttribute("role")).toBeNull();
  });
});
