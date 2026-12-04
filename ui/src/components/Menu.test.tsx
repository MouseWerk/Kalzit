import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  Menu,
  MenuAccount,
  MenuGroup,
  MenuHeading,
  MenuItem,
  MenuSeparator,
  menuItemClass,
} from "./Menu";

describe("Menu", () => {
  it("is a named menu of items that only the arrow keys reach", () => {
    render(
      <Menu label="Konto">
        <MenuAccount name="Ada" detail="ada@example.org" />
        <MenuSeparator />
        <MenuItem label="Profil" icon="user" onSelect={() => {}} />
        <MenuItem label="Abmelden" onSelect={() => {}} />
      </Menu>,
    );
    const menu = screen.getByRole("menu", { name: "Konto" });
    const items = screen.getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual(["Profil", "Abmelden"]);
    for (const item of items) {
      expect(item.tabIndex).toBe(-1);
      expect(menu.contains(item)).toBe(true);
    }
    expect(menu.className).toBe("menu");
    expect(screen.getByRole("separator")).toBeTruthy();
  });

  it("keeps a slot before every label, so labels line up with and without an icon", () => {
    render(
      <Menu label="Aktionen">
        <MenuItem label="Mit Symbol" icon="plus" onSelect={() => {}} />
        <MenuItem label="Ohne" onSelect={() => {}} />
      </Menu>,
    );
    const [first, second] = screen.getAllByRole("menuitem");
    expect(first?.querySelector(".toolbar-menu__check svg")).not.toBeNull();
    expect(second?.querySelector(".toolbar-menu__check")).not.toBeNull();
    expect(second?.querySelector(".toolbar-menu__check svg")).toBeNull();
  });

  it("checks radio and checkbox items, in their group", () => {
    render(
      <Menu label="Darstellung">
        <MenuGroup labelId="theme" label="Farbschema">
          <MenuItem kind="radio" label="Hell" checked onSelect={() => {}} />
          <MenuItem kind="radio" label="Dunkel" checked={false} onSelect={() => {}} />
        </MenuGroup>
        <MenuItem kind="checkbox" label="Kompakt" checked={false} onSelect={() => {}} />
      </Menu>,
    );
    const group = screen.getByRole("group", { name: "Farbschema" });
    const [light, dark] = screen.getAllByRole("menuitemradio");
    expect(group.contains(light ?? null)).toBe(true);
    expect(light?.getAttribute("aria-checked")).toBe("true");
    expect(dark?.getAttribute("aria-checked")).toBe("false");
    expect(light?.querySelector(".toolbar-menu__check svg")).not.toBeNull();
    expect(dark?.querySelector(".toolbar-menu__check svg")).toBeNull();
    expect(screen.getByRole("menuitemcheckbox").getAttribute("aria-checked")).toBe("false");
  });

  it("announces a disabled item but does nothing when it is chosen", () => {
    const select = vi.fn();
    render(
      <Menu label="Panel">
        <MenuItem label="Löschen" danger disabled note="Keine Rechte" onSelect={select} />
      </Menu>,
    );
    const item = screen.getByRole("menuitem", { name: /Löschen/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.className).toBe(menuItemClass({ danger: true }));
    expect(item.textContent).toContain("Keine Rechte");
    fireEvent.click(item);
    expect(select).not.toHaveBeenCalled();
  });

  it("runs the choice of an available item and shows its description", () => {
    const select = vi.fn();
    render(
      <Menu label="Panel">
        <MenuHeading>Teilen</MenuHeading>
        <MenuItem label="Link kopieren" description="Mit Zeitraum" onSelect={select} />
      </Menu>,
    );
    fireEvent.click(screen.getByRole("menuitem", { name: /Link kopieren/ }));
    expect(select).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Mit Zeitraum").className).toBe("toolbar-menu__description");
    expect(screen.getByText("Teilen").getAttribute("role")).toBe("presentation");
  });
});
