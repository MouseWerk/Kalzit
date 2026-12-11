import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BUILT_IN_ROLE_PERMISSIONS, installFakeServer, TEST_USER } from "../../test/fakeServer";
import { renderApp } from "../../test/renderApp";
import { PG_ID } from "../datasources/test/fakeDatasources";
import { fakeProvisioned } from "../provisioning/test/fakeProvisioning";
import { readDraft, writeDraft } from "./draftStore";
import { emptyModel, type PanelModel } from "./model";
import { panelViewKeyOf } from "./panelShortcuts";
import { addDashboard, latest, type StoredDashboard } from "./test/fakeDashboards";

/**
 * A panel edited from the dashboard's normal view (board ContextMenus086, D10 to D13): the
 * editor opens without edit mode, Save stores the panel alone as a new version with Undo, a
 * newer version is built on or compared, and leaving with a change asks first.
 */

// The query editor is a plain text field here (CodeMirror needs a layout jsdom does not have).
vi.mock("../datasources/editors/QueryEditor", () => ({
  QueryEditor: (props: { label?: string; query: unknown; onChange: (query: unknown) => void }) => (
    <textarea
      aria-label={props.label ?? "Query"}
      value={(props.query as { sql?: string } | undefined)?.sql ?? ""}
      onChange={(event) => props.onChange({ sql: event.currentTarget.value })}
    />
  ),
}));

function panel(id: string, title: string, extra: Partial<PanelModel> = {}): PanelModel {
  return {
    id,
    type: "table",
    title,
    grid: { x: 0, y: 0, w: 12, h: 8 },
    targets: [{ refId: "A", datasourceId: PG_ID, query: { sql: "SELECT * FROM orders" } }],
    transformations: [],
    options: {},
    fieldConfig: {},
    ...extra,
  };
}

function setup(role = "editor", rolePermissions?: Record<string, string[]>) {
  const server = installFakeServer({
    signedIn: true,
    ...(rolePermissions === undefined ? {} : { rolePermissions }),
    user: { ...TEST_USER, isServerAdmin: false, orgs: [{ id: "o1", name: "Org", role }] },
  });
  const stored = addDashboard(server.areas.dashboards, "d-main", {
    ...emptyModel("Main"),
    panels: [panel("p1", "Orders"), panel("p2", "Stock", { grid: { x: 12, y: 0, w: 12, h: 8 } })],
  });
  return { server, stored };
}

type User = ReturnType<typeof renderApp>["user"];

async function openMenu(user: User, title: string) {
  const card = await screen.findByRole("article", { name: title });
  await user.click(within(card).getByRole("button", { name: `Panel menu of “${title}”` }));
  return screen.findByRole("menu", { name: `Panel menu of “${title}”` });
}

async function editFromView(user: User, title: string) {
  const menu = await openMenu(user, title);
  await user.click(within(menu).getByRole("menuitem", { name: `Edit “${title}”` }));
  return screen.findByRole("region", { name: "Edit panel" });
}

async function retitle(user: User, editor: HTMLElement, title: string) {
  const field = within(editor).getByRole("textbox", { name: "Panel title" });
  await user.clear(field);
  await user.paste(title);
}

/** Another person saves a new version of the stored dashboard. */
function saveByAnna(stored: StoredDashboard, change: (panels: PanelModel[]) => PanelModel[]) {
  const last = latest(stored);
  stored.versions.push({
    ...last,
    version: last.version + 1,
    authorId: "u-anna",
    authorName: "Anna Weber",
    createdAt: Date.now(),
    model: { ...last.model, panels: change(last.model.panels) },
  });
}

describe("editing a panel from the normal view", () => {
  it("opens the editor without edit mode, with Save in place of Apply", async () => {
    setup();
    const { user, location } = renderApp("/dashboards/d-main");
    const editor = await editFromView(user, "Orders");
    expect(location().pathname).toBe("/dashboards/d-main/panels/p1/edit");
    expect(location().searchStr).toContain("origin=view");
    const actions = within(editor);
    expect(actions.queryByRole("button", { name: "Apply" })).toBeNull();
    expect(actions.queryByRole("button", { name: "Save dashboard…" })).toBeNull();
    // Nothing changed yet: Save waits for a change.
    expect(actions.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
    expect(actions.getByRole("button", { name: /Main/ })).toBeTruthy();
    expect(actions.getByRole("button", { name: "More" })).toBeTruthy();
  });

  it("saves only this panel as a new version, goes back to the view and offers Undo", async () => {
    const { server, stored } = setup();
    const { user, location } = renderApp("/dashboards/d-main");
    const editor = await editFromView(user, "Orders");
    await retitle(user, editor, "Orders today");
    await user.click(within(editor).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(location().pathname).toBe("/dashboards/d-main"));
    expect(location().searchStr).not.toContain("origin");
    const save = server.areas.dashboards.panelSaves[0];
    expect(save?.panelId).toBe("p1");
    expect(save?.body).toMatchObject({ version: 1, message: "Changed panel “Orders today”" });
    expect(latest(stored).version).toBe(2);
    expect(latest(stored).model.panels.map((p) => p.title)).toEqual(["Orders today", "Stock"]);
    expect(await screen.findByRole("article", { name: "Orders today" })).toBeTruthy();
    // Still the normal view: no edit mode, nothing left unsaved.
    expect(screen.queryByRole("button", { name: "Finish editing" })).toBeNull();
    expect(readDraft({ userId: TEST_USER.id, orgId: "o1" }, "d-main", 2)).toBeNull();

    const toast = await screen.findByText("Panel “Orders today” saved · version 2");
    const undo = within(toast.closest(".toast") as HTMLElement).getByRole("button", {
      name: "Undo",
    });
    await user.click(undo);
    await waitFor(() => expect(latest(stored).version).toBe(3));
    expect(server.areas.dashboards.panelSaves[1]?.body).toMatchObject({ version: 2, exact: true });
    expect(latest(stored).model.panels[0]?.title).toBe("Orders");
  });

  it("asks before leaving with a change; Discard leaves the panel as it was", async () => {
    const { server, stored } = setup();
    const { user, location } = renderApp("/dashboards/d-main");
    const editor = await editFromView(user, "Orders");
    await retitle(user, editor, "Orders today");
    await user.click(document.body);
    await user.keyboard("{Escape}");
    const ask = await screen.findByRole("dialog", { name: "Save the change to “Orders today”?" });
    // The close button stays in the editor.
    await user.click(within(ask).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(location().pathname).toBe("/dashboards/d-main/panels/p1/edit");

    await user.click(within(editor).getByRole("button", { name: /Main/ }));
    const again = await screen.findByRole("dialog", { name: "Save the change to “Orders today”?" });
    await user.click(within(again).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(location().pathname).toBe("/dashboards/d-main"));
    expect(await screen.findByRole("article", { name: "Orders" })).toBeTruthy();
    expect(server.areas.dashboards.panelSaves).toHaveLength(0);
    expect(stored.versions).toHaveLength(1);
  });

  it("saves from the leave question, then goes where the way led", async () => {
    const { stored } = setup();
    const { user, location } = renderApp("/dashboards/d-main");
    const editor = await editFromView(user, "Orders");
    await retitle(user, editor, "Orders today");
    await user.click(within(editor).getByRole("button", { name: /Main/ }));
    const ask = await screen.findByRole("dialog", { name: "Save the change to “Orders today”?" });
    await user.click(within(ask).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(location().pathname).toBe("/dashboards/d-main"));
    expect(latest(stored).model.panels[0]?.title).toBe("Orders today");
  });

  it("builds on a newer version that left this panel alone, and says so", async () => {
    const { stored } = setup();
    const { user } = renderApp("/dashboards/d-main");
    const editor = await editFromView(user, "Orders");
    saveByAnna(stored, (panels) =>
      panels.map((p) => (p.id === "p2" ? { ...p, title: "Stock now" } : p)),
    );
    await retitle(user, editor, "Orders today");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved on top of version 2 by Anna Weber.")).toBeTruthy();
    expect(latest(stored).model.panels.map((p) => p.title)).toEqual(["Orders today", "Stock now"]);
  });

  it("compares this panel when a newer version changed it, and saves mine on top", async () => {
    const { server, stored } = setup();
    const { user } = renderApp("/dashboards/d-main");
    const editor = await editFromView(user, "Orders");
    saveByAnna(stored, (panels) =>
      panels.map((p) => (p.id === "p1" ? { ...p, title: "Orders by Anna" } : p)),
    );
    await retitle(user, editor, "Orders today");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    const conflict = await screen.findByRole("dialog", {
      name: "Anna Weber changed this panel in the meantime",
    });
    expect(within(conflict).getByRole("region", { name: "Your change" }).textContent).toContain(
      "Orders today",
    );
    expect(within(conflict).getByRole("region", { name: "By Anna Weber" }).textContent).toContain(
      "Orders by Anna",
    );
    await user.click(within(conflict).getByRole("button", { name: "Save mine" }));
    await waitFor(() => expect(latest(stored).version).toBe(3));
    expect(server.areas.dashboards.panelSaves.at(-1)?.body).toMatchObject({
      version: 1,
      onTop: true,
    });
    expect(latest(stored).model.panels[0]?.title).toBe("Orders today");
  });

  it("goes on in the editor on top of the newer version when the comparison is closed", async () => {
    const { server, stored } = setup();
    const { user } = renderApp("/dashboards/d-main");
    const editor = await editFromView(user, "Orders");
    saveByAnna(stored, (panels) =>
      panels.map((p) => (p.id === "p1" ? { ...p, title: "Orders by Anna" } : p)),
    );
    await retitle(user, editor, "Orders today");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    const conflict = await screen.findByRole("dialog", {
      name: "Anna Weber changed this panel in the meantime",
    });
    await user.click(within(conflict).getByRole("button", { name: "Close" }));
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(latest(stored).version).toBe(3));
    expect(server.areas.dashboards.panelSaves.at(-1)?.body).toMatchObject({ version: 2 });
  });

  it("forgets the newer version it went on with once the editor closes", async () => {
    const { server, stored } = setup();
    const { user, location } = renderApp("/dashboards/d-main");
    const editor = await editFromView(user, "Orders");
    saveByAnna(stored, (panels) =>
      panels.map((p) => (p.id === "p1" ? { ...p, title: "Orders by Anna" } : p)),
    );
    await retitle(user, editor, "Orders today");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    const conflict = await screen.findByRole("dialog", {
      name: "Anna Weber changed this panel in the meantime",
    });
    // Back in the editor on top of Anna's version, then leaving it without saving.
    await user.click(within(conflict).getByRole("button", { name: "Close" }));
    await user.click(within(editor).getByRole("button", { name: /Main/ }));
    const ask = await screen.findByRole("dialog", { name: "Save the change to “Orders today”?" });
    await user.click(within(ask).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(location().pathname).toBe("/dashboards/d-main"));

    // A new opening sends the version it opened on, here the one still in the page: the server
    // then compares, and Anna's panel is never overwritten unseen.
    const again = await editFromView(user, "Orders");
    await retitle(user, again, "Orders tomorrow");
    await user.click(within(again).getByRole("button", { name: "Save" }));
    expect(
      await screen.findByRole("dialog", { name: "Anna Weber changed this panel in the meantime" }),
    ).toBeTruthy();
    expect(server.areas.dashboards.panelSaves.at(-1)?.body).toMatchObject({ version: 1 });
    expect(latest(stored).model.panels[0]?.title).toBe("Orders by Anna");
  });

  it("undoes a save on top of a newer version back to that version's panel", async () => {
    const { stored } = setup();
    const { user } = renderApp("/dashboards/d-main");
    const editor = await editFromView(user, "Orders");
    saveByAnna(stored, (panels) =>
      panels.map((p) => (p.id === "p1" ? { ...p, title: "Orders by Anna" } : p)),
    );
    await retitle(user, editor, "Orders today");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    const conflict = await screen.findByRole("dialog", {
      name: "Anna Weber changed this panel in the meantime",
    });
    await user.click(within(conflict).getByRole("button", { name: "Close" }));
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(latest(stored).version).toBe(3));
    const toast = await screen.findByText("Panel “Orders today” saved · version 3");
    await user.click(
      within(toast.closest(".toast") as HTMLElement).getByRole("button", { name: "Undo" }),
    );
    await waitFor(() => expect(latest(stored).version).toBe(4));
    expect(latest(stored).model.panels[0]?.title).toBe("Orders by Anna");
  });

  it("adds a panel removed in a newer version back with Add back and save", async () => {
    const { server, stored } = setup();
    const { user } = renderApp("/dashboards/d-main");
    const editor = await editFromView(user, "Orders");
    saveByAnna(stored, (panels) => panels.filter((p) => p.id !== "p1"));
    await retitle(user, editor, "Orders today");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    const conflict = await screen.findByRole("dialog", { name: "Anna Weber removed this panel" });
    await user.click(within(conflict).getByRole("button", { name: "Add back and save" }));
    await waitFor(() => expect(latest(stored).version).toBe(3));
    expect(server.areas.dashboards.panelSaves.at(-1)?.body).toMatchObject({ onTop: true });
    expect(latest(stored).model.panels.map((p) => p.title)).toEqual(["Stock", "Orders today"]);
  });

  it("keeps only Save beside More on a phone, with Discard in More", async () => {
    // A phone-width window: the editor's narrow query matches (and the shell's wide one not).
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width: 48rem)",
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    setup();
    const { user, location } = renderApp("/dashboards/d-main");
    const editor = await editFromView(user, "Orders");
    expect(within(editor).queryByRole("button", { name: "Discard" })).toBeNull();
    await user.click(within(editor).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: /^Discard/ }));
    await waitFor(() => expect(location().pathname).toBe("/dashboards/d-main"));
  });

  it("moves the change into edit mode with Continue in edit mode", async () => {
    const { server } = setup();
    const { user, location } = renderApp("/dashboards/d-main");
    const editor = await editFromView(user, "Orders");
    await retitle(user, editor, "Orders today");
    await user.click(within(editor).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: /Continue in edit mode/ }));
    await waitFor(() => expect(location().pathname).toBe("/dashboards/d-main"));
    expect(await screen.findByRole("article", { name: "Orders today" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Finish editing" })).toBeTruthy();
    expect(server.areas.dashboards.panelSaves).toHaveLength(0);
  });

  it("brings an unsaved change back after a reload, and says so", async () => {
    const { stored } = setup();
    const model = latest(stored).model;
    writeDraft({ userId: TEST_USER.id, orgId: "o1" }, "d-main", {
      version: 1,
      model,
      editor: { key: "p1", panel: { ...(model.panels[0] as PanelModel), title: "Orders kept" } },
      fromView: true,
    });
    renderApp("/dashboards/d-main/panels/p1/edit?origin=view");
    const editor = await screen.findByRole("region", { name: "Edit panel" });
    expect(within(editor).getByRole("textbox", { name: "Panel title" })).toHaveProperty(
      "value",
      "Orders kept",
    );
    expect(await screen.findByText("Unsaved change restored")).toBeTruthy();
    // The view editor's change is no draft: no edit mode came back with it.
    expect(within(editor).queryByRole("button", { name: "Apply" })).toBeNull();
  });

  it("greys Edit with the reason when live public links refuse the save", async () => {
    const { server } = setup();
    server.areas.dashboards.publicLinksBlockSave.push("d-main");
    const { user } = renderApp("/dashboards/d-main");
    const menu = await openMenu(user, "Orders");
    const edit = within(menu).getByRole("menuitem", { name: /Edit “Orders”/ });
    expect(edit.getAttribute("aria-disabled")).toBe("true");
    expect(edit.textContent).toContain("shared publicly");
  });

  it("greys Edit with the reason when the dashboard is managed in files", async () => {
    // Those who read the provisioning records see it; others learn it from the server's refusal.
    const { server } = setup("editor", {
      editor: [...(BUILT_IN_ROLE_PERMISSIONS.editor ?? []), "provisioning:read"],
    });
    server.areas.provisioning.resources.push(fakeProvisioned());
    const { user } = renderApp("/dashboards/d-main");
    const menu = await openMenu(user, "Orders");
    await waitFor(() =>
      expect(
        within(menu)
          .getByRole("menuitem", { name: /Edit “Orders”/ })
          .getAttribute("aria-disabled"),
      ).toBe("true"),
    );
    expect(within(menu).getByRole("menuitem", { name: /Edit “Orders”/ }).textContent).toContain(
      "managed in files",
    );
  });

  it.each([
    ["live public links refuse the save", "shared publicly"],
    ["the dashboard is managed in files", "managed in files"],
  ])("greys the single view's Edit with its reason when %s", async (_, reason) => {
    const { server } = setup("editor", {
      editor: [...(BUILT_IN_ROLE_PERMISSIONS.editor ?? []), "provisioning:read"],
    });
    if (reason === "shared publicly") {
      server.areas.dashboards.publicLinksBlockSave.push("d-main");
    } else {
      server.areas.provisioning.resources.push(fakeProvisioned());
    }
    const { user, location } = renderApp("/dashboards/d-main?viewPanel=p1");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Edit “Orders”" }).getAttribute("aria-disabled"),
      ).toBe("true"),
    );
    const edit = screen.getByRole("button", { name: "Edit “Orders”" });
    // The reason is the button's description, for screen readers too.
    const described = edit.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(described)?.textContent).toBe(reason);
    await user.click(edit);
    expect(location().pathname).toBe("/dashboards/d-main");
    expect(location().search).toMatchObject({ viewPanel: "p1" });
  });

  it("leaves the browser's menu and offers no editing in kiosk mode", async () => {
    setup();
    const { user, location } = renderApp("/dashboards/d-main?kiosk=kiosk");
    const card = await screen.findByRole("article", { name: "Orders" });
    // Not prevented: the browser shows its own menu.
    expect(fireEvent.contextMenu(card, { clientX: 20, clientY: 20 })).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
    card.focus();
    await user.keyboard("e");
    expect(location().pathname).toBe("/dashboards/d-main");
  });

  it("shows no Edit to viewers", async () => {
    setup("viewer");
    const { user } = renderApp("/dashboards/d-main");
    const menu = await openMenu(user, "Orders");
    expect(within(menu).queryByRole("menuitem", { name: /Edit/ })).toBeNull();
  });

  it("opens the editor with E on the focused panel", async () => {
    setup();
    const { user, location } = renderApp("/dashboards/d-main");
    const card = await screen.findByRole("article", { name: "Orders" });
    within(card).getByRole("button", { name: "Panel menu of “Orders”" }).focus();
    await user.keyboard("e");
    await waitFor(() => expect(location().pathname).toBe("/dashboards/d-main/panels/p1/edit"));
    expect(location().searchStr).toContain("origin=view");
  });
});

describe("panelViewKeyOf", () => {
  it("names E as the edit key", () => {
    const event = new KeyboardEvent("keydown", { key: "e" });
    Object.defineProperty(event, "target", { value: document.body });
    expect(panelViewKeyOf(event)).toBe("edit");
  });
});
