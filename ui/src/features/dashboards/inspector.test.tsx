import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { installFakeServer, TEST_USER } from "../../test/fakeServer";
import { renderApp } from "../../test/renderApp";
import { PG_ID } from "../datasources/test/fakeDatasources";
import { emptyModel, type PanelModel } from "./model";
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

function setup(extra: PanelModel[] = []) {
  const server = installFakeServer({
    signedIn: true,
    user: { ...TEST_USER, isServerAdmin: false, orgs: [{ id: "o1", name: "Org", role: "editor" }] },
  });
  addDashboard(server.areas.dashboards, "d-main", {
    ...emptyModel("Main"),
    rows: [{ id: "r1", title: "Details", collapsed: false }],
    panels: [
      panel("p1", "Orders"),
      ...extra,
      panel("p2", "Stock", { rowId: "r1", grid: { x: 0, y: 0, w: 6, h: 5 } }),
    ],
  });
  return server;
}

/** The inspector of the selected panel: its own landmark, in a drawer over the canvas. */
function inspectorOf(title: string): Promise<HTMLElement> {
  return screen.findByRole("complementary", { name: title });
}

/** Selects a panel by a click on its card's body and returns its inspector. */
async function selectPanel(user: ReturnType<typeof renderApp>["user"], title: string) {
  await user.click(bodyOf(await screen.findByRole("article", { name: title })));
  return inspectorOf(title);
}

async function openEditing() {
  const rendered = renderApp("/dashboards/d-main?edit=true");
  const card = await screen.findByRole("article", { name: "Orders" });
  return { ...rendered, card };
}

/** The card's body: a click there selects the panel (the header starts a drag). */
function bodyOf(card: HTMLElement): HTMLElement {
  return card.querySelector(".panel-card__body") as HTMLElement;
}

describe("selecting a panel while editing", () => {
  it("marks the panel, shows its size and toolbar, and opens the inspector", async () => {
    setup();
    const { user, card } = await openEditing();
    await user.click(bodyOf(card));
    expect(card.getAttribute("aria-current")).toBe("true");
    expect(card.querySelector(".panel-card__size")?.textContent).toBe("12 × 8");
    const toolbar = within(card).getByRole("group", { name: "Actions for Orders" });
    expect(within(toolbar).getByRole("button", { name: "Edit “Orders”" })).toBeTruthy();
    const inspector = await inspectorOf("Orders");
    expect(inspector.closest(".dash-inspector")).not.toBeNull();
    expect(within(inspector).getByText("Table in no row")).toBeTruthy();
    // No outline and no column of tools beside the panels.
    expect(screen.queryByRole("navigation", { name: "Outline" })).toBeNull();
    expect(screen.queryByRole("complementary", { name: "Dashboard tools" })).toBeNull();
  });

  it("changes title, description, size, transparency and visualization from the inspector", async () => {
    setup();
    const { user, card } = await openEditing();
    await user.click(bodyOf(card));
    const inspector = await inspectorOf("Orders");

    const title = within(inspector).getByRole("textbox", { name: "Panel title" });
    await user.clear(title);
    await user.type(title, "Orders today");
    expect(await screen.findByRole("article", { name: "Orders today" })).toBeTruthy();

    await user.type(within(inspector).getByRole("textbox", { name: "Description" }), "Per day.");
    const renamed = screen.getByRole("article", { name: "Orders today" });
    expect(within(renamed).getByRole("button", { name: "About Orders today" })).toBeTruthy();

    await user.click(within(inspector).getByRole("radio", { name: "6 of 24 columns" }));
    await user.click(within(inspector).getByRole("button", { name: "Height larger" }));
    await waitFor(() =>
      expect(renamed.querySelector(".panel-card__size")?.textContent).toBe("6 × 9"),
    );
    expect(
      within(inspector)
        .getByRole("radio", { name: "6 of 24 columns" })
        .getAttribute("aria-checked"),
    ).toBe("true");

    await user.click(within(inspector).getByRole("switch", { name: "Transparent background" }));
    expect(renamed.className).toContain("panel-card--transparent");

    await user.click(within(inspector).getByRole("button", { name: "Stat" }));
    expect(
      within(inspector).getByRole("button", { name: "Stat" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(within(inspector).getByText("Stat in no row")).toBeTruthy();
  });

  it("closes its drawer with the close button or Escape, focus back on the panel", async () => {
    setup();
    const { user, card } = await openEditing();
    // Nothing selected: no drawer, the panels have the canvas to themselves.
    expect(document.querySelector(".dash-inspector")).toBeNull();
    let inspector = await selectPanel(user, "Orders");
    await user.click(within(inspector).getByRole("button", { name: "Close inspector" }));
    await waitFor(() => expect(document.querySelector(".dash-inspector")).toBeNull());
    expect(card.getAttribute("aria-current")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(card).getByRole("button", { name: "Panel menu of “Orders”" }),
      ),
    );

    inspector = await selectPanel(user, "Stock");
    expect(within(inspector).getByText("Table in Details")).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.querySelector(".dash-inspector")).toBeNull());
  });

  it("selects with Enter on the arrange handle, not on every tab stop", async () => {
    setup();
    const { user, card } = await openEditing();
    const handle = within(card).getByRole("button", { name: "Arrange “Orders”" });
    handle.focus();
    expect(card.getAttribute("aria-current")).toBeNull();
    await user.keyboard("{Enter}");
    expect(card.getAttribute("aria-current")).toBe("true");
    // The actions follow the handle in the tab order.
    await user.tab();
    expect(document.activeElement).toBe(
      within(card).getByRole("button", { name: "Edit “Orders”" }),
    );
  });

  it("does not select the panel when a control inside it is used", async () => {
    setup([panel("p3", "Returns", { grid: { x: 12, y: 0, w: 12, h: 8 }, description: "Why." })]);
    const { user } = await openEditing();
    const card = await screen.findByRole("article", { name: "Returns" });
    await user.click(within(card).getByRole("button", { name: "About Returns" }));
    expect(card.getAttribute("aria-current")).toBeNull();
  });

  it("selects the panel whose menu opens, on the first click, instead of the one selected", async () => {
    setup([panel("p3", "Returns", { grid: { x: 12, y: 0, w: 12, h: 8 } })]);
    const { user, card } = await openEditing();
    await user.click(bodyOf(card));
    expect(card.getAttribute("aria-current")).toBe("true");
    const other = await screen.findByRole("article", { name: "Returns" });
    await user.click(within(other).getByRole("button", { name: "Panel menu of “Returns”" }));
    expect(await screen.findByRole("menu", { name: "Panel menu of “Returns”" })).toBeTruthy();
    expect(other.getAttribute("aria-current")).toBe("true");
    expect(card.getAttribute("aria-current")).toBeNull();
    await user.keyboard("{Escape}");
  });

  it("selects the panel from its arrange handle", async () => {
    setup();
    const { user, card } = await openEditing();
    await user.click(within(card).getByRole("button", { name: "Arrange “Orders”" }));
    expect(card.getAttribute("aria-current")).toBe("true");
  });

  it("opens the editor from Edit in the selected panel's header", async () => {
    setup();
    const { user, card, location } = await openEditing();
    await user.click(bodyOf(card));
    const toolbar = within(card).getByRole("group", { name: "Actions for Orders" });
    // A real press: pointer down and up on the button, which the header's drag leaves alone.
    await user.click(within(toolbar).getByRole("button", { name: "Edit “Orders”" }));
    await waitFor(() => expect(location().pathname).toBe("/dashboards/d-main/panels/p1/edit"));
  });

  it("ends a drag whose release never reached the page, and listens no further", async () => {
    setup();
    const { card } = await openEditing();
    const title = card.querySelector(".panel-card__title") as HTMLElement;
    const pointer = (type: string, init: { x: number; buttons: number }) => {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: init.buttons,
        clientX: init.x,
        clientY: 10,
      });
      Object.defineProperty(event, "pointerId", { value: 1 });
      return event;
    };
    act(() => {
      title.dispatchEvent(pointer("pointerdown", { x: 10, buttons: 1 }));
    });
    // Past the threshold with the button held: a drag.
    act(() => {
      window.dispatchEvent(pointer("pointermove", { x: 120, buttons: 1 }));
    });
    expect(card.className).toContain("panel-card--dragging");
    // The button is up without a pointerup: the drag ends as a cancel.
    act(() => {
      window.dispatchEvent(pointer("pointermove", { x: 130, buttons: 0 }));
    });
    expect(card.className).not.toContain("panel-card--dragging");
    // Its listeners are gone: a later move with a button held starts nothing.
    act(() => {
      window.dispatchEvent(pointer("pointermove", { x: 300, buttons: 1 }));
    });
    expect(card.className).not.toContain("panel-card--dragging");
  });

  it("opens the panel in the editor on a double click on its content", async () => {
    setup();
    const { card, location } = await openEditing();
    // A double click that selects no text (user-event would select a word of the table).
    fireEvent.dblClick(bodyOf(card));
    await waitFor(() => expect(location().pathname).toBe("/dashboards/d-main/panels/p1/edit"));
  });

  it("clamps X to the grid and pushes an overlapped panel down when Y changes", async () => {
    setup([panel("p3", "Returns", { grid: { x: 0, y: 8, w: 12, h: 4 } })]);
    const { user } = await openEditing();
    let inspector = await selectPanel(user, "Returns");
    const y = within(inspector).getByRole("spinbutton", { name: "Row (Y)" });
    await user.clear(y);
    // Nothing moves while typing, and an empty field is fine on the way.
    expect((y as HTMLInputElement).value).toBe("");
    await user.type(y, "0");
    await user.tab();
    await waitFor(() => expect((y as HTMLInputElement).value).toBe("0"));
    // Orders, which Returns now covers, went below it.
    const orders = screen.getByRole("article", { name: "Orders" });
    await waitFor(() => expect(orders.style.getPropertyValue("--row")).toBe("5"));

    const x = within(inspector).getByRole("spinbutton", { name: "Column (X)" });
    await user.clear(x);
    await user.type(x, "30{Enter}");
    await waitFor(() => expect((x as HTMLInputElement).value).toBe("12"));
    // Returns left Orders' columns: Orders floats back up into the free space.
    inspector = await selectPanel(user, "Orders");
    const ordersY = within(inspector).getByRole("spinbutton", { name: "Row (Y)" });
    expect((ordersY as HTMLInputElement).value).toBe("0");
  });

  it("shows a description as text, never as markup", async () => {
    const markup = '<img src="x" onerror="window.__hit = 1">';
    setup([panel("p3", "Returns", { grid: { x: 12, y: 0, w: 12, h: 4 }, description: markup })]);
    await openEditing();
    const returns = await screen.findByRole("article", { name: "Returns" });
    expect(returns.querySelector("img")).toBeNull();
    expect(returns.querySelector(".panel-card__about-text")?.textContent).toBe(markup);
  });

  it("keeps each visualization's options when switching back and forth", async () => {
    setup([
      panel("p3", "Returns", {
        type: "stat",
        grid: { x: 12, y: 0, w: 12, h: 4 },
        options: { graphMode: "none" },
      }),
    ]);
    const { user } = await openEditing();
    const inspector = await selectPanel(user, "Returns");
    await user.click(within(inspector).getByRole("button", { name: "Table" }));
    expect(within(inspector).getByText("Table in no row")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save dashboard" })).toHaveProperty(
      "disabled",
      false,
    );
    await user.click(within(inspector).getByRole("button", { name: "Stat" }));
    expect(within(inspector).getByText("Stat in no row")).toBeTruthy();
    // Back to where it started, options included: nothing is left to save.
    expect(screen.getByRole("button", { name: "Save dashboard" })).toHaveProperty("disabled", true);
  });

  it("removes a panel and moves focus to the next panel", async () => {
    setup([panel("p3", "Returns", { grid: { x: 0, y: 8, w: 12, h: 4 } })]);
    const { user } = await openEditing();
    const inspector = await selectPanel(user, "Orders");
    await user.click(within(inspector).getByRole("button", { name: "Delete" }));
    const returns = screen.getByRole("article", { name: "Returns" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(returns).getByRole("button", { name: "Panel menu of “Returns”" }),
      ),
    );
  });

  it("makes a library panel and unlinks one from the inspector", async () => {
    const server = setup([
      panel("p3", "Returns", { grid: { x: 12, y: 0, w: 12, h: 4 }, libraryPanelId: "lib1" }),
    ]);
    server.areas.dashboardFeatures.libraryPanels.push({
      id: "lib1",
      folderId: null,
      name: "Shared returns",
      model: { ...panel("p3", "Returns") },
      version: 1,
    });
    const { user } = await openEditing();
    let inspector = await selectPanel(user, "Orders");
    await user.click(within(inspector).getByRole("button", { name: /^Library/ }));
    await user.click(within(inspector).getByRole("button", { name: "Make library panel…" }));
    expect(await screen.findByRole("dialog", { name: "Make library panel" })).toBeTruthy();
    await user.keyboard("{Escape}");

    inspector = await selectPanel(user, "Returns");
    await user.click(within(inspector).getByRole("button", { name: /^Library/ }));
    expect(within(inspector).getByText(/“Shared returns”/)).toBeTruthy();
    await user.click(
      within(inspector).getByRole("button", { name: "Keep as a panel of this dashboard only" }),
    );
    expect(
      await within(inspector).findByRole("button", { name: "Make library panel…" }),
    ).toBeTruthy();
  });
});
