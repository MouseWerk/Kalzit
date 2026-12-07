import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getTimeSettings } from "../../lib/timeSettings";
import { bindingsOf, shortcutsOf } from "../../shortcuts/registry";
import { installFakeServer, TEST_USER } from "../../test/fakeServer";
import { renderApp } from "../../test/renderApp";
import { pickOption, waitForOption } from "../../test/select";
import { PG_ID } from "../datasources/test/fakeDatasources";
import { diffModels } from "./diff";
import { type DashboardModel, emptyModel, type PanelModel } from "./model";
import { addDashboard, latest } from "./test/fakeDashboards";

/**
 * The dashboard header and the time picker through the whole app against the fake server: the
 * time controls and their shortcuts, the refresh menu, quick range search, recent ranges, the
 * calendar, copy and paste, and the dashboard's own time options.
 */

// Spies on boxes and the window's size never outlive their test, failed or not.
afterEach(() => {
  vi.restoreAllMocks();
});

function asRole(role: string) {
  return { ...TEST_USER, isServerAdmin: false, orgs: [{ id: "o1", name: "Org", role }] };
}

const orders: PanelModel = {
  id: "p1",
  type: "table",
  title: "Orders",
  grid: { x: 0, y: 0, w: 12, h: 8 },
  targets: [{ refId: "A", datasourceId: PG_ID, query: { sql: "SELECT * FROM orders" } }],
  transformations: [],
  options: {},
  fieldConfig: {},
};

function setup(role: string, extra: Partial<DashboardModel> = {}) {
  const server = installFakeServer({ signedIn: true, user: asRole(role) });
  const stored = addDashboard(server.areas.dashboards, "d-main", {
    ...emptyModel("Main"),
    panels: [orders],
    ...extra,
  });
  return { server, stored };
}

/** The range the last panel query ran with. */
function lastRange(server: ReturnType<typeof setup>["server"]) {
  const call = server.calls.filter((c) => c.path.includes("/panels/")).at(-1);
  return (call?.body as { timeRange?: { from: number; to: number } } | undefined)?.timeRange;
}

describe("time controls", () => {
  it("moves and zooms the range with its buttons and with t and the arrow keys", async () => {
    setup("viewer");
    const { user, location } = renderApp("/dashboards/d-main");
    await screen.findByRole("heading", { level: 1, name: "Main" });
    const controls = screen.getByRole("group", { name: "Time range" });
    await user.click(
      within(controls).getByRole("button", {
        name: "Move the time range back, T, then Left arrow",
      }),
    );
    expect(location().search).toMatchObject({ from: "now-12h", to: "now-6h" });
    await user.keyboard("t{ArrowRight}");
    expect(location().search).toMatchObject({ from: "now-6h", to: "now" });
    await user.keyboard("tz");
    expect(location().search).toMatchObject({ from: "now-12h", to: "now" });
    // "t" alone, or another key after it, does nothing.
    await user.keyboard("t");
    await user.keyboard("x{ArrowLeft}");
    expect(location().search).toMatchObject({ from: "now-12h", to: "now" });
    await user.click(
      within(controls).getByRole("button", { name: "Zoom out: twice the time range, T, then Z" }),
    );
    expect(location().search).toMatchObject({ from: "now-24h", to: "now" });
    // Every control names itself and its shortcut: a sequence in its name, never in
    // aria-keyshortcuts, where the space would mean "or".
    const forward = within(controls).getByRole("button", {
      name: "Move the time range forward, T, then Right arrow",
    });
    expect(forward.hasAttribute("aria-keyshortcuts")).toBe(false);
  });

  it("copies the range with t c and pastes it with t v", async () => {
    setup("viewer");
    const { user, location } = renderApp("/dashboards/d-main");
    await screen.findByRole("heading", { level: 1, name: "Main" });
    await user.keyboard("tc");
    expect(await screen.findByText("Time range copied.")).toBeTruthy();
    await user.keyboard("t{ArrowLeft}");
    expect(location().search).toMatchObject({ from: "now-12h", to: "now-6h" });
    await user.keyboard("tv");
    await waitFor(() => expect(location().search).toMatchObject({ from: "now-6h", to: "now" }));
    await navigator.clipboard.writeText("not a range");
    await user.keyboard("tv");
    expect(await screen.findByText(/The clipboard holds no time range/)).toBeTruthy();
  });

  it("says so when the browser offers no clipboard (plain HTTP)", async () => {
    setup("viewer");
    const { user, location } = renderApp("/dashboards/d-main");
    await screen.findByRole("heading", { level: 1, name: "Main" });
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    try {
      await user.keyboard("tc");
      expect(await screen.findByText(/The time range could not be copied/)).toBeTruthy();
      await user.keyboard("tv");
      expect(await screen.findByText(/Nothing could be pasted/)).toBeTruthy();
      expect(location().search).not.toHaveProperty("from");
    } finally {
      if (clipboard !== undefined) {
        Object.defineProperty(navigator, "clipboard", clipboard);
      }
    }
  });

  it("lists the time shortcuts in the shortcuts help", () => {
    expect(
      shortcutsOf("time").map((s) =>
        bindingsOf(s.id)
          .map((b) => (b.kind === "sequence" ? b.steps.join(" ") : ""))
          .join(),
      ),
    ).toEqual(["T ArrowLeft", "T ArrowRight", "T Z", "T C", "T V"]);
  });
});

describe("time picker", () => {
  it("searches the quick ranges and takes the first match with Enter", async () => {
    setup("viewer", { fiscalYearStartMonth: 4 });
    const { user, location } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: /^Time range: Last 6 hours/ }));
    const picker = screen.getByRole("dialog", { name: "Time range" });
    const search = within(picker).getByRole("searchbox", { name: "Search quick ranges" });
    expect(document.activeElement).toBe(search);
    // The current range is marked by tint and weight (aria-pressed), the fiscal ones are offered.
    expect(
      within(picker).getByRole("button", { name: "Last 6 hours" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(within(picker).getByRole("button", { name: "Previous fiscal year" })).toBeTruthy();
    await user.type(search, "yester");
    const list = within(picker)
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(list).toEqual(["Yesterday", "Day before yesterday"]);
    await user.type(search, "{Enter}");
    expect(location().search).toMatchObject({ from: "now-1d/d", to: "now-1d/d" });
    expect(screen.queryByRole("dialog", { name: "Time range" })).toBeNull();
    // Focus is back on the button.
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /^Time range: Yesterday/ }),
    );
  });

  it("offers no fiscal ranges without a fiscal year, and closes with Escape", async () => {
    setup("viewer");
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: /^Time range: Last 6 hours/ }));
    const picker = screen.getByRole("dialog", { name: "Time range" });
    expect(within(picker).queryByRole("button", { name: "Previous fiscal year" })).toBeNull();
    await user.type(within(picker).getByRole("searchbox"), "nothing like this");
    expect(within(picker).getByText("No quick range matches.")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Time range" })).toBeNull();
  });

  /**
   * Opens the picker with its button at 500 to 532 px in a window 1000 px high and the picker's
   * content 400 px high. The spacing tokens are not loaded here, so gutter and gap are 0.
   */
  async function openPlaced() {
    setup("viewer");
    const { user } = renderApp("/dashboards/d-main");
    const button = await screen.findByRole("button", { name: /^Time range: Last 6 hours/ });
    // On the prototype, so the box holds for whichever element the toolbar renders as the button.
    const box = { top: 500 };
    const original = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains("time-picker__button")
        ? new DOMRect(400, box.top, 200, 32)
        : original.call(this);
    });
    const height = vi.spyOn(document.documentElement, "clientHeight", "get");
    height.mockReturnValue(1000);
    await user.click(button);
    const picker = await screen.findByRole("dialog", { name: "Time range" });
    vi.spyOn(picker, "scrollHeight", "get").mockReturnValue(400);
    window.dispatchEvent(new Event("resize"));
    expect(picker.style.getPropertyValue("--popover-top")).toBe("532px");
    return { picker, height, box };
  }

  /** Two animation frames, the most the picker takes to follow its button. */
  const twoFrames = () =>
    new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

  it("follows its button after a scroll outside it, not after one inside it", async () => {
    const { picker, box } = await openPlaced();
    // The page scrolls and takes the button up by 100 px: placed again within the next frames.
    box.top = 400;
    fireEvent.scroll(document);
    await waitFor(() => expect(picker.style.getPropertyValue("--popover-top")).toBe("432px"));
    // Its second frame of following passes too.
    await twoFrames();
    // A scroll in the picker's own list moves nothing outside it: no new placement.
    box.top = 300;
    const list = picker.querySelector(".time-picker__presets");
    expect(list).not.toBeNull();
    fireEvent.scroll(list as Element);
    await twoFrames();
    await twoFrames();
    expect(picker.style.getPropertyValue("--popover-top")).toBe("432px");
  });

  it("leaves no frame behind when it closes with a placement pending", async () => {
    const { box } = await openPlaced();
    const request = vi.spyOn(window, "requestAnimationFrame");
    const cancel = vi.spyOn(window, "cancelAnimationFrame");
    box.top = 400;
    fireEvent.scroll(document);
    const pending = request.mock.results.at(-1)?.value as number | undefined;
    expect(pending).toBeDefined();
    // Escape closes it at once, before the frame runs.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Time range" })).toBeNull();
    expect(cancel).toHaveBeenCalledWith(pending);
    // The frames pass without a placement on the removed picker, and without an error.
    await twoFrames();
    expect(screen.queryByRole("dialog", { name: "Time range" })).toBeNull();
  });

  it("is placed again when only the window's height changes, and closes when its width does", async () => {
    const { picker, height } = await openPlaced();
    expect(picker.style.getPropertyValue("--popover-top")).toBe("532px");
    expect(picker.style.getPropertyValue("--popover-bottom")).toBe("auto");
    expect(picker.style.getPropertyValue("--popover-max")).toBe("468px");
    // Shorter (a phone's soft keyboard): still open, now above its button with the room there.
    height.mockReturnValue(700);
    window.dispatchEvent(new Event("resize"));
    expect(screen.getByRole("dialog", { name: "Time range" })).toBe(picker);
    expect(picker.style.getPropertyValue("--popover-top")).toBe("auto");
    expect(picker.style.getPropertyValue("--popover-bottom")).toBe("200px");
    expect(picker.style.getPropertyValue("--popover-max")).toBe("500px");
    // Taller again: back below, limited to the new room.
    height.mockReturnValue(1200);
    window.dispatchEvent(new Event("resize"));
    expect(picker.style.getPropertyValue("--popover-top")).toBe("532px");
    expect(picker.style.getPropertyValue("--popover-max")).toBe("668px");
    // Another width closes it.
    const width = window.innerWidth;
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(width + 100);
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Time range" })).toBeNull());
  });

  it("remembers ranges this account applied and picks days on the calendar", async () => {
    setup("viewer");
    const { user, location } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: /^Time range: Last 6 hours/ }));
    let picker = screen.getByRole("dialog", { name: "Time range" });
    expect(within(picker).queryByRole("heading", { name: "Recently used" })).toBeNull();
    await user.click(within(picker).getByRole("button", { name: "Pick the start day" }));
    const grid = within(picker).getByRole("table", { name: /Pick the start day/ });
    const days = within(grid).getAllByRole("button");
    await user.click(days[9] as HTMLElement);
    const from = within(picker).getByRole("textbox", { name: "From" }) as HTMLInputElement;
    expect(from.value).toMatch(/^\d{4}-\d{2}-10 00:00:00$/);
    // The calendar now picks the end.
    const endGrid = within(picker).getByRole("table", { name: /Pick the end day/ });
    await user.click(within(endGrid).getAllByRole("button")[11] as HTMLElement);
    const to = within(picker).getByRole("textbox", { name: "To" }) as HTMLInputElement;
    expect(to.value).toMatch(/^\d{4}-\d{2}-12 23:59:59$/);
    await user.click(within(picker).getByRole("button", { name: "Apply time range" }));
    const applied = location().search as { from: string; to: string };
    expect(applied.from).toMatch(/Z$/);

    await user.click(screen.getByRole("button", { name: /^Time range: / }));
    picker = screen.getByRole("dialog", { name: "Time range" });
    const recent = within(picker).getByRole("list", { name: "Recently used" });
    expect(within(recent).getAllByRole("button")).toHaveLength(1);
    await user.click(within(picker).getByRole("button", { name: "Last 15 minutes" }));
    // Quick ranges are not kept as recent: they are always in the list.
    await user.click(screen.getByRole("button", { name: /^Time range: Last 15 minutes/ }));
    picker = screen.getByRole("dialog", { name: "Time range" });
    expect(
      within(within(picker).getByRole("list", { name: "Recently used" })).getAllByRole("button"),
    ).toHaveLength(1);
  });

  it("moves through the calendar with the keyboard", async () => {
    setup("viewer");
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: /^Time range: Last 6 hours/ }));
    const picker = screen.getByRole("dialog", { name: "Time range" });
    await user.click(within(picker).getByRole("button", { name: "Pick the start day" }));
    const grid = within(picker).getByRole("table", { name: /Pick the start day/ });
    const tabbable = grid.querySelectorAll('button[tabindex="0"]');
    expect(tabbable).toHaveLength(1);
    (tabbable[0] as HTMLElement).focus();
    const start = document.activeElement?.getAttribute("aria-label");
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement?.getAttribute("aria-label")).not.toBe(start);
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe(start);
  });
});

describe("refresh", () => {
  it("offers the dashboard's own intervals and shows the one running", async () => {
    setup("viewer", { refreshIntervals: [15, 120] });
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Refresh automatically" }));
    const menu = screen.getByRole("menu", { name: "Refresh automatically" });
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual([
      "Auto refresh off",
      "Every 15 seconds",
      "Every 2 minutes",
      "Live",
    ]);
    expect(items[0]?.getAttribute("aria-checked")).toBe("true");
    await user.click(items[1] as HTMLElement);
    const button = screen.getByRole("button", {
      name: "Refresh automatically: Every 15 seconds",
    });
    expect(button.textContent).toContain("15s");
    expect(document.activeElement).toBe(button);
  });
});

describe("the dashboard's time options", () => {
  it("resolves the range in the dashboard's zone and with its now delay, only while it is open", async () => {
    const { server } = setup("viewer", { timeZone: "Asia/Tokyo", nowDelay: "5m" });
    const { user } = renderApp("/dashboards/d-main");
    await screen.findByRole("heading", { level: 1, name: "Main" });
    await waitFor(() => expect(getTimeSettings().timeZone).toBe("Asia/Tokyo"));
    const before = Date.now();
    await waitFor(() => expect(lastRange(server)).toBeDefined());
    const range = lastRange(server) ?? { from: 0, to: 0 };
    expect(range.to).toBeLessThanOrEqual(before - 5 * 60_000 + 1000);
    expect(range.to - range.from).toBe(6 * 3_600_000);
    await user.click(screen.getByRole("button", { name: /^Time range: Last 6 hours/ }));
    expect(screen.getByText(/^Times in Asia\/Tokyo.*as this dashboard sets$/)).toBeTruthy();
    await user.keyboard("{Escape}");
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    await user.click(within(nav).getByRole("link", { name: "Dashboards" }));
    await waitFor(() => expect(getTimeSettings().timeZone).toBeNull());
  });

  it("sets them in the settings, checks them, and saves them with the dashboard", async () => {
    const { stored } = setup("editor");
    const { user } = renderApp("/dashboards/d-main");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const nav = await screen.findByRole("navigation", { name: "Settings sections" });
    await user.click(within(nav).getByRole("link", { name: "Time options" }));
    const dialog = await screen.findByRole("region", { name: "Time options" });
    await pickOption(user, within(dialog).getByRole("combobox", { name: "Time zone" }), "UTC");
    await pickOption(
      user,
      within(dialog).getByRole("combobox", { name: "First day of the week" }),
      "sunday",
    );
    await pickOption(
      user,
      within(dialog).getByRole("combobox", { name: "Fiscal year starts in" }),
      "7",
    );
    await user.type(within(dialog).getByRole("textbox", { name: "Now delay" }), "1m");
    const intervals = within(dialog).getByRole("textbox", { name: "Refresh intervals" });
    await user.type(intervals, "1m, 2s");
    await pickOption(
      user,
      within(dialog).getByRole("combobox", { name: "Shared cursor" }),
      "tooltip",
    );
    await user.click(screen.getByRole("button", { name: "Save…" }));
    expect(within(dialog).getByText("2s is not an interval from 5s to 1d.")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Save dashboard" })).toBeNull();
    await user.clear(intervals);
    await user.type(intervals, "5m, 30s, 5m");
    await user.click(screen.getByRole("button", { name: "Save…" }));
    const save = screen.getByRole("dialog", { name: "Save dashboard" });
    await user.click(within(save).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(latest(stored as never).version).toBe(2));
    expect(latest(stored as never).model).toMatchObject({
      timeZone: "UTC",
      weekStart: "sunday",
      fiscalYearStartMonth: 7,
      nowDelay: "1m",
      refreshIntervals: [30, 300],
      sharedCursor: "tooltip",
    });
  });

  it("names a change of the time options in the version comparison", () => {
    const before = emptyModel("Main");
    expect(diffModels(before, { ...before, sharedCursor: "crosshair" })).toEqual([
      { kind: "timeOptions" },
    ]);
    expect(diffModels(before, { ...before, refreshIntervals: [30] })).toEqual([
      { kind: "refresh" },
    ]);
  });
});

describe("the former rail's tools in the toolbar", () => {
  it("offers export, info and the filter bar to a viewer, without Add or an outline", async () => {
    setup("viewer");
    const { user } = renderApp("/dashboards/d-main");
    await screen.findByRole("heading", { level: 1, name: "Main" });
    expect(screen.queryByRole("complementary", { name: "Dashboard tools" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Outline" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "More ways to share" }));
    expect(
      within(screen.getByRole("menu", { name: "More ways to share" })).getByRole("menuitem", {
        name: "Export as JSON",
      }),
    ).toBeTruthy();
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(
      within(screen.getByRole("menu", { name: "More" })).getByRole("menuitem", {
        name: "Dashboard info",
      }),
    );
    const info = screen.getByRole("dialog", { name: "About this dashboard" });
    expect(within(info).getByText("Panels").nextElementSibling?.textContent).toBe("1");
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(
      within(screen.getByRole("menu", { name: "View" })).getByRole("menuitemcheckbox", {
        name: "Filter bar",
      }),
    );
    expect(screen.queryByRole("region", { name: "Variables" })).toBeNull();
  });
});

describe("saving the range and values on screen as defaults", () => {
  const region = { name: "region", type: "custom" as const, options: ["eu", "us"], current: "eu" };

  async function changeBoth(user: ReturnType<typeof renderApp>["user"]) {
    await screen.findByRole("heading", { level: 1, name: "Main" });
    const save = screen.getByRole("button", { name: "Save dashboard" });
    expect(save).toHaveProperty("disabled", true);
    const controls = screen.getByRole("group", { name: "Time range" });
    await user.click(
      within(controls).getByRole("button", {
        name: "Move the time range back, T, then Left arrow",
      }),
    );
    await pickOption(user, screen.getByRole("combobox", { name: "region" }), "us");
    // Nothing else changed, yet there is something Save may keep.
    expect(save).toHaveProperty("disabled", false);
    await user.click(save);
    return screen.getByRole("dialog", { name: "Save dashboard" });
  }

  it("keeps the stored defaults unless asked, and saves the range when ticked", async () => {
    const { stored } = setup("editor", { variables: [region] });
    const { user } = renderApp("/dashboards/d-main?edit=true");
    const dialog = await changeBoth(user);
    const range = within(dialog).getByRole("checkbox", {
      name: "Save the current time range as the dashboard’s default",
    });
    const values = within(dialog).getByRole("checkbox", {
      name: "Save the current variable values as defaults",
    });
    expect(range).toHaveProperty("checked", false);
    expect(values).toHaveProperty("checked", false);
    await user.click(range);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(stored.versions).toHaveLength(2));
    expect(latest(stored).model.timeRange).toEqual({ from: "now-12h", to: "now-6h" });
    expect(latest(stored).model.variables[0]?.current).toBe("eu");
  });

  it("saves the values on screen when ticked, and leaves the range", async () => {
    const { stored } = setup("editor", { variables: [region] });
    const { user } = renderApp("/dashboards/d-main?edit=true");
    const dialog = await changeBoth(user);
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: "Save the current variable values as defaults",
      }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(stored.versions).toHaveLength(2));
    expect(latest(stored).model.timeRange).toEqual({ from: "now-6h", to: "now" });
    expect(latest(stored).model.variables[0]?.current).toBe("us");
  });

  it("offers neither choice when range and values are the saved ones", async () => {
    setup("editor", { variables: [region] });
    const { user } = renderApp("/dashboards/d-main?edit=true");
    await screen.findByRole("heading", { level: 1, name: "Main" });
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const general = await screen.findByRole("region", { name: "General" });
    await user.type(within(general).getByRole("textbox", { name: "Title" }), " 2");
    await user.click(screen.getByRole("button", { name: "Save…" }));
    const dialog = screen.getByRole("dialog", { name: "Save dashboard" });
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
  });

  it("does not count a query variable's first option, picked by the bar, as a change", async () => {
    const { server } = setup("editor", {
      variables: [
        { name: "city", type: "query", datasourceId: PG_ID, query: { sql: "SELECT city" } },
      ],
    });
    server.areas.dashboards.variableOptions.city = [
      { value: "graz", label: "Graz" },
      { value: "wien", label: "Wien" },
    ];
    renderApp("/dashboards/d-main?edit=true");
    const city = await screen.findByRole("combobox", { name: "city" });
    await waitForOption(city, "Graz");
    await waitFor(() => expect(city.textContent).toContain("Graz"));
    expect(screen.getByRole("button", { name: "Save dashboard" })).toHaveProperty("disabled", true);
  });

  it("saves nothing while only the range differs and no box is ticked", async () => {
    const { stored } = setup("editor");
    const { user } = renderApp("/dashboards/d-main?edit=true");
    await screen.findByRole("heading", { level: 1, name: "Main" });
    const controls = screen.getByRole("group", { name: "Time range" });
    await user.click(
      within(controls).getByRole("button", {
        name: "Move the time range back, T, then Left arrow",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Save dashboard" }));
    const dialog = screen.getByRole("dialog", { name: "Save dashboard" });
    const submit = within(dialog).getByRole("button", { name: "Save" });
    expect(submit).toHaveProperty("disabled", true);
    expect(
      within(dialog).getByText(
        "Nothing else about the dashboard changed. Tick what to save as its default.",
      ),
    ).toBeTruthy();
    await user.keyboard("{Enter}");
    expect(stored.versions).toHaveLength(1);
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: "Save the current time range as the dashboard’s default",
      }),
    );
    expect(submit).toHaveProperty("disabled", false);
  });
});
