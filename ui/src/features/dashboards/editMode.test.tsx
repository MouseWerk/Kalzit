import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { shortcutsOf } from "../../shortcuts/registry";
import { installFakeServer, TEST_USER } from "../../test/fakeServer";
import { renderApp } from "../../test/renderApp";
import { PG_ID } from "../datasources/test/fakeDatasources";
import { emptyModel, type PanelModel } from "./model";
import { clearCopiedPanel, panelShortcutOf } from "./panelShortcuts";
import { addDashboard } from "./test/fakeDashboards";

const panel = (id: string, title: string, extra: Partial<PanelModel> = {}): PanelModel => ({
  id,
  type: "table",
  title,
  grid: { x: 0, y: 0, w: 12, h: 8 },
  targets: [{ refId: "A", datasourceId: PG_ID, query: { sql: "SELECT * FROM orders" } }],
  transformations: [],
  options: {},
  fieldConfig: {},
  ...extra,
});

function setup(
  panels: PanelModel[] = [
    panel("p1", "Orders"),
    panel("p2", "Stock", { grid: { x: 12, y: 0, w: 12, h: 8 } }),
  ],
) {
  const server = installFakeServer({
    signedIn: true,
    user: { ...TEST_USER, isServerAdmin: false, orgs: [{ id: "o1", name: "Org", role: "editor" }] },
  });
  addDashboard(server.areas.dashboards, "d-main", { ...emptyModel("Main"), panels });
  return server;
}

afterEach(() => clearCopiedPanel());

async function openEditing() {
  const rendered = renderApp("/dashboards/d-main?edit=true");
  const card = await screen.findByRole("article", { name: "Orders" });
  return { ...rendered, card };
}

/** Selects the panel by a click on its body (the header starts a drag). */
async function select(user: ReturnType<typeof renderApp>["user"], card: HTMLElement) {
  await user.click(card.querySelector(".panel-card__body") as HTMLElement);
}

const count = (name: string) => screen.queryAllByRole("article", { name }).length;

describe("edit mode after its board", () => {
  it("shows an Editing tag and the board's button labels, not a status paragraph", async () => {
    setup();
    await openEditing();
    const tag = document.querySelector(".dashboard__tag");
    expect(tag?.textContent).toBe("Editing");
    // The tag sits in a live region, so entering edit mode is announced.
    expect(tag?.closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByText(/^Edit mode/)).toBeNull();
    expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Finish editing" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save dashboard" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: "Dashboard tools" })).toBeNull();
  });

  it("puts the former rail's tools in View and More, as the board does", async () => {
    setup();
    const { user } = renderApp("/dashboards/d-main");
    await screen.findByRole("article", { name: "Orders" });
    expect(screen.queryByRole("complementary", { name: "Dashboard tools" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Outline" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "View" }));
    const view = screen.getByRole("menu", { name: "View" });
    for (const name of ["Filter bar", "Annotations"]) {
      const entry = within(view).getByRole("menuitemcheckbox", { name });
      expect(entry.getAttribute("aria-checked")).toBe("true");
    }
    for (const name of ["Kiosk mode", "TV mode", "Full screen"]) {
      expect(within(view).getByRole("menuitem", { name })).toBeTruthy();
    }
    await user.click(within(view).getByRole("menuitemcheckbox", { name: "Annotations" }));
    await user.click(screen.getByRole("button", { name: "View" }));
    expect(
      within(screen.getByRole("menu", { name: "View" }))
        .getByRole("menuitemcheckbox", { name: "Annotations" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "More" }));
    const more = screen.getByRole("menu", { name: "More" });
    for (const name of ["Settings", "History", "Dashboard info"]) {
      expect(within(more).getByRole("menuitem", { name })).toBeTruthy();
    }
    // Kiosk and TV are in View now, not twice.
    expect(within(more).queryByRole("menuitem", { name: "Kiosk mode" })).toBeNull();
    expect(
      await within(more).findByRole("menuitemcheckbox", { name: "Pin to sidebar" }),
    ).toBeTruthy();
    await user.click(within(more).getByRole("menuitem", { name: "Dashboard info" }));
    expect(await screen.findByRole("dialog", { name: "About this dashboard" })).toBeTruthy();
  });

  it("opens the Add popover from the button at the end of the canvas", async () => {
    setup();
    const { user } = await openEditing();
    await user.click(screen.getByRole("button", { name: "Add panel or row" }));
    const pane = await screen.findByRole("dialog", { name: "Add" });
    expect(document.activeElement).toBe(within(pane).getByRole("searchbox"));
    expect(within(pane).getByRole("button", { name: /^Row/ })).toBeTruthy();
  });

  it("gives focus back to the button that opened the Add popover", async () => {
    setup();
    const { user } = await openEditing();
    const canvasAdd = screen.getByRole("button", { name: "Add panel or row" });
    const toolbarAdd = screen.getByRole("button", { name: "Add" });

    // From the canvas' end: Escape, then Tab past the popover's last control.
    await user.click(canvasAdd);
    await screen.findByRole("dialog", { name: "Add" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add" })).toBeNull());
    expect(document.activeElement).toBe(canvasAdd);

    await user.click(canvasAdd);
    const pane = await screen.findByRole("dialog", { name: "Add" });
    const controls = within(pane).getAllByRole("button");
    controls.at(-1)?.focus();
    await user.tab();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add" })).toBeNull());
    expect(document.activeElement).toBe(canvasAdd);

    // From the toolbar: back to the toolbar's Add.
    await user.click(toolbarAdd);
    await screen.findByRole("dialog", { name: "Add" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add" })).toBeNull());
    expect(document.activeElement).toBe(toolbarAdd);
  });

  it("has no add button at the canvas' end outside edit mode", async () => {
    setup();
    renderApp("/dashboards/d-main");
    await screen.findByRole("article", { name: "Orders" });
    expect(screen.queryByRole("button", { name: "Add panel or row" })).toBeNull();
    expect(document.querySelector(".dashboard__tag")).toBeNull();
  });
});

describe("making room while a panel is dragged", () => {
  /** A card's row in the grid, as drawn. */
  const rowOf = (name: string) =>
    screen.getByRole("article", { name }).style.getPropertyValue("--row");

  /** Presses on the header of Orders and moves right onto Stock's place, not letting go. */
  async function dragOrdersOntoStock(card: HTMLElement) {
    const header = card.querySelector(".panel-card__header") as HTMLElement;
    fireEvent.pointerDown(header, { button: 0, buttons: 1, pointerId: 1, clientX: 10 });
    fireEvent.pointerMove(window, { buttons: 1, pointerId: 1, clientX: 600 });
    // Stock gives way below Orders while the button is still down.
    await waitFor(() => expect(rowOf("Stock")).toBe("9"));
  }

  it("changes nothing when a drop lands the panel on its own cell, in a section with a gap", async () => {
    // Stock stands six rows down, a gap above it as a loaded dashboard may have.
    setup([
      panel("p1", "Orders", { grid: { x: 0, y: 0, w: 12, h: 4 } }),
      panel("p2", "Stock", { grid: { x: 12, y: 6, w: 12, h: 4 } }),
    ]);
    const { card } = await openEditing();
    expect(rowOf("Stock")).toBe("7");
    // Orders two rows down: nothing is below it, so it would float back to its own cell; the
    // preview compacts the section meanwhile.
    const header = card.querySelector(".panel-card__header") as HTMLElement;
    fireEvent.pointerDown(header, {
      button: 0,
      buttons: 1,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.pointerMove(window, { buttons: 1, pointerId: 1, clientX: 10, clientY: 74 });
    await waitFor(() => expect(rowOf("Stock")).toBe("1"));
    fireEvent.pointerUp(window, { button: 0, pointerId: 1, clientX: 10, clientY: 74 });
    // The drop keeps nothing: what is shown is the stored layout, and there is nothing to save.
    await waitFor(() => expect(rowOf("Stock")).toBe("7"));
    expect(rowOf("Orders")).toBe("1");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(rowOf("Stock")).toBe("7");
    expect(screen.getByRole("button", { name: "Save dashboard" })).toHaveProperty("disabled", true);
  });

  it("moves the neighbour before the drop, puts it back on Escape, and keeps it on a drop", async () => {
    setup();
    const { card } = await openEditing();
    expect(rowOf("Stock")).toBe("1");
    await dragOrdersOntoStock(card);
    // Nothing is in the dashboard yet: the preview only.
    expect(screen.getByRole("button", { name: "Save dashboard" })).toHaveProperty("disabled", true);

    // Escape puts every panel back, and the release afterwards drops nothing.
    const press = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    window.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    await waitFor(() => expect(rowOf("Stock")).toBe("1"));
    fireEvent.pointerUp(window, { button: 0, pointerId: 1, clientX: 600 });
    expect(rowOf("Stock")).toBe("1");
    expect(screen.getByRole("button", { name: "Save dashboard" })).toHaveProperty("disabled", true);
    // Still editing: Escape ended the drag, nothing else.
    expect(screen.getByRole("button", { name: "Finish editing" })).toBeTruthy();

    // The same drag dropped keeps what the preview showed.
    await dragOrdersOntoStock(screen.getByRole("article", { name: "Orders" }));
    fireEvent.pointerUp(window, { button: 0, pointerId: 1, clientX: 600 });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save dashboard" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(rowOf("Stock")).toBe("9");
    const orders = screen.getByRole("article", { name: "Orders" });
    expect([
      orders.style.getPropertyValue("--col"),
      orders.style.getPropertyValue("--row"),
    ]).toEqual(["13", "1"]);
  });
});

describe("arranging that changes nothing or is cut short", () => {
  const rowOf = (name: string) =>
    screen.getByRole("article", { name }).style.getPropertyValue("--row");

  it("puts every panel back when the window loses focus during a drag", async () => {
    setup();
    const { card } = await openEditing();
    const header = card.querySelector(".panel-card__header") as HTMLElement;
    fireEvent.pointerDown(header, { button: 0, buttons: 1, pointerId: 1, clientX: 10 });
    fireEvent.pointerMove(window, { buttons: 1, pointerId: 1, clientX: 600 });
    await waitFor(() => expect(rowOf("Stock")).toBe("9"));
    // Alt+Tab: the release never reaches the page.
    fireEvent.blur(window);
    await waitFor(() => expect(rowOf("Stock")).toBe("1"));
    // The drag is over: a later move and release change nothing.
    fireEvent.pointerMove(window, { buttons: 1, pointerId: 1, clientX: 620 });
    fireEvent.pointerUp(window, { button: 0, pointerId: 1, clientX: 620 });
    expect(rowOf("Stock")).toBe("1");
    expect(screen.getByRole("button", { name: "Save dashboard" })).toHaveProperty("disabled", true);
  });

  it("leaves the dashboard unchanged for a key that cannot move the panel", async () => {
    setup();
    const { user } = await openEditing();
    const stock = screen.getByRole("article", { name: "Stock" });
    within(stock).getByRole("button", { name: "Arrange “Stock”" }).focus();
    // Stock stands in the last column with nothing below it.
    await user.keyboard("{ArrowRight}{ArrowDown}");
    expect(screen.getByText("Stock: column 13, row 1, 12 columns wide, 8 rows high.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save dashboard" })).toHaveProperty("disabled", true);
    // A key that does move it changes the dashboard.
    await user.keyboard("{ArrowLeft}");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save dashboard" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
  });
});

describe("panel shortcuts while editing", () => {
  it("duplicates the selected panel with Ctrl+D, and Undo takes the copy back", async () => {
    setup();
    const { user, card } = await openEditing();
    await select(user, card);
    await user.keyboard("{Control>}d{/Control}");
    await waitFor(() => expect(count("Orders")).toBe(2));
    expect(await screen.findByText("Duplicated “Orders”.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save dashboard" })).toHaveProperty(
      "disabled",
      false,
    );
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(count("Orders")).toBe(1));
  });

  it("deletes the focused panel with Delete, and Undo puts it back", async () => {
    setup();
    const { user } = await openEditing();
    const stock = screen.getByRole("article", { name: "Stock" });
    within(stock).getByRole("button", { name: "Panel menu of “Stock”" }).focus();
    await user.keyboard("{Delete}");
    await waitFor(() => expect(screen.queryByRole("article", { name: "Stock" })).toBeNull());
    expect(await screen.findByText("Deleted “Stock”.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByRole("article", { name: "Stock" })).toBeTruthy();
    expect([count("Orders"), count("Stock")]).toEqual([1, 1]);
  });

  it("copies with Ctrl+C and pastes with Ctrl+V, also from the Add popover", async () => {
    setup();
    const { user, card } = await openEditing();
    await select(user, card);
    await user.keyboard("{Control>}c{/Control}");
    expect(
      await screen.findByText("Copied “Orders”. Paste it with Ctrl+V, in another dashboard too."),
    ).toBeTruthy();
    await user.keyboard("{Control>}v{/Control}");
    await waitFor(() => expect(count("Orders")).toBe(2));
    expect(await screen.findByText("Pasted “Orders”.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Add" }));
    const pane = await screen.findByRole("dialog", { name: "Add" });
    await user.click(within(pane).getByRole("button", { name: /^Paste copied panel/ }));
    await waitFor(() => expect(count("Orders")).toBe(3));
  });

  it("opens the selected panel in the editor with E", async () => {
    setup();
    const { user, card, location } = await openEditing();
    await select(user, card);
    await user.keyboard("e");
    await waitFor(() => expect(location().pathname).toBe("/dashboards/d-main/panels/p1/edit"));
  });

  it("leaves keys typed into a field alone", async () => {
    setup();
    const { user, card } = await openEditing();
    await select(user, card);
    await user.click(screen.getByRole("button", { name: "Add" }));
    const filter = within(await screen.findByRole("dialog", { name: "Add" })).getByRole(
      "searchbox",
      { name: "What do you want to add?" },
    );
    await user.click(filter);
    await user.keyboard("e{Delete}{Control>}d{/Control}");
    expect([count("Orders"), count("Stock")]).toEqual([1, 1]);
    expect(screen.queryByRole("region", { name: "Edit panel" })).toBeNull();
  });

  it("does nothing outside edit mode", async () => {
    setup();
    const { user } = renderApp("/dashboards/d-main");
    const stock = await screen.findByRole("article", { name: "Stock" });
    within(stock).getByRole("button", { name: "Panel menu of “Stock”" }).focus();
    await user.keyboard("{Delete}{Control>}d{/Control}");
    expect([count("Orders"), count("Stock")]).toEqual([1, 1]);
  });

  it("do nothing while a menu is open", async () => {
    setup();
    const { user } = await openEditing();
    const stock = screen.getByRole("article", { name: "Stock" });
    await user.click(within(stock).getByRole("button", { name: "Panel menu of “Stock”" }));
    expect(screen.getByRole("menu")).toBeTruthy();
    await user.keyboard("{Delete}{Control>}d{/Control}");
    expect([count("Orders"), count("Stock")]).toEqual([1, 1]);
  });

  it("moves focus from the inspector to the next panel when its panel is deleted", async () => {
    setup();
    const { user, card } = await openEditing();
    await select(user, card);
    const inspector = await screen.findByRole("complementary", { name: "Orders" });
    within(inspector).getByRole("button", { name: "Open in editor" }).focus();
    await user.keyboard("{Delete}");
    await waitFor(() => expect(count("Orders")).toBe(0));
    const stock = screen.getByRole("article", { name: "Stock" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(stock).getByRole("button", { name: "Panel menu of “Stock”" }),
      ),
    );
  });

  it("selects a pasted panel, focuses its menu, and Undo takes it back", async () => {
    setup();
    const { user, card } = await openEditing();
    await select(user, card);
    await user.keyboard("{Control>}c{/Control}{Control>}v{/Control}");
    await waitFor(() => expect(count("Orders")).toBe(2));
    const pasted = screen.getAllByRole("article", { name: "Orders" })[1] as HTMLElement;
    expect(pasted.getAttribute("aria-current")).toBe("true");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(pasted).getByRole("button", { name: "Panel menu of “Orders”" }),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(count("Orders")).toBe(1));
  });

  it("leaves Ctrl+C to the browser while text is selected", async () => {
    setup();
    const { user, card } = await openEditing();
    await select(user, card);
    const heading = within(card).getAllByText("Orders")[0] as HTMLElement;
    window.getSelection()?.selectAllChildren(heading);
    await user.keyboard("{Control>}c{/Control}");
    window.getSelection()?.removeAllRanges();
    await user.keyboard("{Control>}v{/Control}");
    expect(screen.queryByText(/^Copied “Orders”/)).toBeNull();
    expect(count("Orders")).toBe(1);
  });

  it("are listed in the shortcut help", () => {
    // E opens the editor in the normal view too (board ContextMenus086, D11).
    expect(shortcutsOf("dashboard").map((s) => s.id)).toContain("panel.edit");
    expect(shortcutsOf("dashboardEdit").map((s) => s.id)).toEqual(
      expect.arrayContaining(["panel.duplicate", "panel.copy", "panel.paste", "panel.remove"]),
    );
  });
});

describe("panelShortcutOf", () => {
  const press = (init: KeyboardEventInit, target: Element = document.body) => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    Object.defineProperty(event, "target", { value: target });
    return event;
  };

  it("reads Ctrl on Windows and Linux, Cmd on macOS", () => {
    expect(panelShortcutOf(press({ key: "d", ctrlKey: true }), false)).toBe("duplicate");
    expect(panelShortcutOf(press({ key: "d", metaKey: true }), false)).toBeNull();
    expect(panelShortcutOf(press({ key: "c", metaKey: true }), true)).toBe("copy");
    expect(panelShortcutOf(press({ key: "V", ctrlKey: true }), false)).toBe("paste");
    expect(panelShortcutOf(press({ key: "Delete" }), false)).toBe("remove");
    expect(panelShortcutOf(press({ key: "Backspace" }), false)).toBeNull();
    expect(panelShortcutOf(press({ key: "Backspace" }), true)).toBe("remove");
    expect(panelShortcutOf(press({ key: "e" }), false)).toBe("edit");
    expect(panelShortcutOf(press({ key: "e", shiftKey: true }), false)).toBeNull();
    expect(panelShortcutOf(press({ key: "d", ctrlKey: true, altKey: true }), false)).toBeNull();
  });

  it("never fires in fields, editors or widgets with keys of their own", () => {
    const input = document.createElement("input");
    const editor = document.createElement("div");
    editor.className = "cm-editor";
    const grid = document.createElement("div");
    grid.setAttribute("role", "grid");
    const cell = document.createElement("span");
    grid.append(cell);
    for (const target of [input, editor, cell]) {
      expect(panelShortcutOf(press({ key: "Delete" }, target), false)).toBeNull();
    }
  });
});

describe("the inspector's time override", () => {
  it("is a switch that shows the panel's own range and keeps it while switched off", async () => {
    setup();
    const { user, card } = await openEditing();
    await select(user, card);
    const inspector = await screen.findByRole("complementary", { name: "Orders" });
    const toggle = within(inspector).getByRole("switch", { name: "Override time range" });
    expect(toggle).toHaveProperty("checked", false);
    expect(within(inspector).queryByRole("textbox", { name: "Own time range" })).toBeNull();

    await user.click(toggle);
    const from = within(inspector).getByRole("textbox", { name: "Own time range" });
    await user.type(from, "now-24h");
    expect(
      within(inspector).getByText("Applies to this panel only; its title shows the note."),
    ).toBeTruthy();

    await user.click(toggle);
    expect(within(inspector).queryByRole("textbox", { name: "Own time range" })).toBeNull();
    await user.click(toggle);
    expect(within(inspector).getByRole("textbox", { name: "Own time range" })).toHaveProperty(
      "value",
      "now-24h",
    );
  });
});
