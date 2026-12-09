import { act, createEvent, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ContextMenu,
  LONG_PRESS_MS,
  type MenuOpening,
  menuInGroups,
  useContextMenu,
  useContextTrigger,
  useRowContextMenu,
  withTrigger,
} from "./ContextMenu";
import type { MenuEntry } from "./Menu";

const view = vi.fn();
const inspect = vi.fn();

const ENTRIES: MenuEntry[] = menuInGroups([
  {
    key: "open",
    label: "Open",
    entries: [
      { key: "view", label: "View", shortcut: "panel.view", onSelect: view },
      { key: "inspect", label: "Inspect", shortcut: "panel.inspect", onSelect: inspect },
    ],
  },
  {
    key: "output",
    label: "Output",
    entries: [
      { key: "image", label: "Save image", reason: "no data yet", onSelect: vi.fn() },
      { key: "export", label: "Export…", onSelect: vi.fn() },
    ],
  },
]);

/** A panel-like thing with a field, a widget of its own and a link inside. */
function Thing({ always = false, entries = ENTRIES }: { always?: boolean; entries?: MenuEntry[] }) {
  const menu = useContextMenu({ title: "Orders", detail: "Panel · Stat", entries, always });
  return (
    <>
      <article aria-label="Orders" tabIndex={-1} {...menu.trigger} data-open={menu.open}>
        <button type="button">More</button>
        <input aria-label="Search" />
        <div role="application" aria-label="Canvas">
          canvas
        </div>
        <img alt="Logo" src="data:," />
        <p>Some text</p>
      </article>
      <ContextMenu {...menu.props} />
    </>
  );
}

const thing = () => screen.getByRole("article", { name: "Orders" });
const menuOf = () => screen.queryByRole("menu", { name: "Orders, Panel · Stat" });

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("a context menu", () => {
  it("opens at a right click with its heading, the first available entry focused", () => {
    render(<Thing />);
    const event = fireEvent.contextMenu(screen.getByText("Some text"), {
      clientX: 40,
      clientY: 50,
    });
    // The browser's own menu does not show.
    expect(event).toBe(false);
    const menu = menuOf();
    expect(menu).not.toBeNull();
    expect(menu?.getAttribute("data-via")).toBe("pointer");
    expect(within(menu as HTMLElement).getByText("Orders")).toBeTruthy();
    expect(within(menu as HTMLElement).getByText("Panel · Stat")).toBeTruthy();
    // Groups are announced with their heading.
    expect(within(menu as HTMLElement).getByRole("group", { name: "Open" })).toBeTruthy();
    expect(document.activeElement?.textContent).toContain("View");
    expect(document.activeElement?.getAttribute("aria-keyshortcuts")).toBe("V");
    expect(thing().getAttribute("data-open")).toBe("true");
  });

  it("keeps an unavailable entry in the arrow-key order with its reason", async () => {
    const user = userEvent.setup();
    render(<Thing />);
    fireEvent.contextMenu(screen.getByText("Some text"), { clientX: 4, clientY: 4 });
    await user.keyboard("{ArrowDown}{ArrowDown}");
    const image = screen.getByRole("menuitem", { name: /Save image/ });
    expect(document.activeElement).toBe(image);
    expect(image.getAttribute("aria-disabled")).toBe("true");
    expect(image.getAttribute("title")).toBe("no data yet");
    await user.click(image);
    expect(menuOf()).not.toBeNull();
  });

  it("moves round with the arrows, jumps by first letter, and chooses with Enter", async () => {
    const user = userEvent.setup();
    render(<Thing />);
    fireEvent.contextMenu(screen.getByText("Some text"), { clientX: 4, clientY: 4 });
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement?.textContent).toContain("Export");
    await user.keyboard("i");
    expect(document.activeElement?.textContent).toContain("Inspect");
    await user.keyboard("{End}{Home}");
    expect(document.activeElement?.textContent).toContain("View");
    await user.keyboard("{Enter}");
    expect(view).toHaveBeenCalledTimes(1);
    expect(menuOf()).toBeNull();
    // The focus goes back to the thing it was for.
    expect(document.activeElement).toBe(thing());
  });

  it("closes on Escape and on Tab, giving the focus back", async () => {
    const user = userEvent.setup();
    render(<Thing />);
    fireEvent.contextMenu(screen.getByText("Some text"), { clientX: 4, clientY: 4 });
    await user.keyboard("{Escape}");
    expect(menuOf()).toBeNull();
    expect(document.activeElement).toBe(thing());
    fireEvent.contextMenu(screen.getByText("Some text"), { clientX: 4, clientY: 4 });
    await user.keyboard("{Tab}");
    expect(menuOf()).toBeNull();
    expect(document.activeElement).toBe(thing());
  });

  it("closes on a click elsewhere without pulling the focus back, and ignores a right click in itself", () => {
    render(<Thing />);
    fireEvent.contextMenu(screen.getByText("Some text"), { clientX: 4, clientY: 4 });
    const menu = menuOf() as HTMLElement;
    expect(fireEvent.contextMenu(menu)).toBe(false);
    expect(menuOf()).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(menuOf()).toBeNull();
  });

  it("leaves Shift, fields, images, widgets with keys of their own and selected text to the browser", () => {
    render(<Thing />);
    expect(fireEvent.contextMenu(screen.getByText("Some text"), { shiftKey: true })).toBe(true);
    expect(fireEvent.contextMenu(screen.getByRole("textbox", { name: "Search" }))).toBe(true);
    expect(fireEvent.contextMenu(screen.getByRole("img", { name: "Logo" }))).toBe(true);
    expect(fireEvent.contextMenu(screen.getByRole("application", { name: "Canvas" }))).toBe(true);
    expect(menuOf()).toBeNull();
  });

  it("never leaves the browser's menu where it is always its own (the graph canvas)", () => {
    render(<Thing always />);
    expect(fireEvent.contextMenu(screen.getByText("Some text"), { shiftKey: true })).toBe(false);
    expect(menuOf()).not.toBeNull();
  });

  it("opens from Shift+F10 and the menu key at the focus, not in a field", async () => {
    const user = userEvent.setup();
    render(<Thing />);
    screen.getByRole("button", { name: "More" }).focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    expect(menuOf()?.getAttribute("data-via")).toBe("keyboard");
    await user.keyboard("{Escape}");
    // The focus goes back to where it was.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More" }));
    fireEvent.keyDown(document.activeElement as Element, { key: "ContextMenu" });
    expect(menuOf()).not.toBeNull();
    await user.keyboard("{Escape}");
    screen.getByRole("textbox", { name: "Search" }).focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    expect(menuOf()).toBeNull();
  });

  it("opens from a long press of 500 ms, with rows for the finger", () => {
    vi.useFakeTimers();
    render(<Thing />);
    const text = screen.getByText("Some text");
    fireEvent.pointerDown(text, { pointerType: "touch", pointerId: 1, clientX: 100, clientY: 200 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS - 1));
    expect(menuOf()).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(menuOf()?.getAttribute("data-via")).toBe("touch");
    fireEvent.pointerUp(text, { pointerType: "touch", pointerId: 1 });
    // The click of the lifted finger is not a tap on the thing.
    const tap = vi.fn();
    thing().addEventListener("click", tap);
    fireEvent.click(text);
    expect(tap).not.toHaveBeenCalled();

    // Only the browser's own menu event after the press is swallowed, never a mouse's right click.
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(menuOf()).toBeNull();
    const right = createEvent.contextMenu(text, { clientX: 30, clientY: 30 });
    Object.defineProperty(right, "pointerType", { value: "mouse" });
    fireEvent(text, right);
    expect(menuOf()?.getAttribute("data-via")).toBe("pointer");
  });

  it("does not open when the finger moves more than 8 px, lifts early or a second finger comes", () => {
    vi.useFakeTimers();
    render(<Thing />);
    const text = screen.getByText("Some text");
    const touch = (id: number) => ({
      pointerType: "touch",
      pointerId: id,
      clientX: 100,
      clientY: 200,
    });
    fireEvent.pointerDown(text, touch(1));
    fireEvent.pointerMove(text, { ...touch(1), clientX: 109 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(menuOf()).toBeNull();
    fireEvent.pointerUp(text, touch(1));

    fireEvent.pointerDown(text, touch(2));
    fireEvent.pointerUp(text, touch(2));
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(menuOf()).toBeNull();

    fireEvent.pointerDown(text, touch(3));
    fireEvent.pointerDown(text, touch(4));
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(menuOf()).toBeNull();
  });

  it("ignores a mouse press held long", () => {
    vi.useFakeTimers();
    render(<Thing />);
    fireEvent.pointerDown(screen.getByText("Some text"), { pointerType: "mouse", pointerId: 1 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS * 2));
    expect(menuOf()).toBeNull();
  });
});

/** Rows whose header has no menu: the trigger declines there. */
function Rows() {
  const trigger = useContextTrigger((opening) => opening.target.closest("tbody tr") !== null);
  return (
    <table {...trigger}>
      <thead>
        <tr>
          <th>Name</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>Anna</td>
        </tr>
      </tbody>
    </table>
  );
}

describe("a trigger that declines", () => {
  it("leaves the browser's menu where it has none", () => {
    render(<Rows />);
    expect(fireEvent.contextMenu(screen.getByText("Name"))).toBe(true);
    expect(fireEvent.contextMenu(screen.getByRole("cell", { name: "Anna" }))).toBe(false);
  });
});

/** A panel with a table whose rows have menus of their own; its header has none. */
function Nested({ table = true }: { table?: boolean }) {
  const panel = useContextMenu({ title: "Orders", detail: "Panel · Stat", entries: ENTRIES });
  const [row, setRow] = useState<MenuOpening | null>(null);
  return (
    <>
      <button type="button">Elsewhere</button>
      <article aria-label="Orders" tabIndex={-1} {...panel.trigger}>
        <p>Total</p>
        {table ? <PanelRows onRow={setRow} /> : null}
      </article>
      <ContextMenu {...panel.props} />
      <ContextMenu
        opening={row}
        title="Anna"
        entries={[{ key: "open", label: "Open", onSelect: vi.fn() }]}
        onClose={() => setRow(null)}
      />
    </>
  );
}

/** The table of `Nested` with its own trigger, so both can go away during a press. */
function PanelRows({ onRow }: { onRow: (opening: MenuOpening) => void }) {
  const rows = useContextTrigger((opening) => {
    if (opening.target.closest("tbody tr") === null) return false;
    onRow(opening);
    return true;
  });
  return (
    <table {...rows}>
      <thead>
        <tr>
          <th>Name</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>Anna</td>
        </tr>
      </tbody>
    </table>
  );
}

describe("nested triggers", () => {
  const press = (element: HTMLElement, id = 1) =>
    fireEvent.pointerDown(element, {
      pointerType: "touch",
      pointerId: id,
      isPrimary: true,
      clientX: 10,
      clientY: 10,
    });

  it("open one menu for one long press: the inner one, or the outer one where the inner has none", () => {
    vi.useFakeTimers();
    render(<Nested />);
    press(screen.getByRole("cell", { name: "Anna" }));
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(screen.getAllByRole("menu").map((menu) => menu.getAttribute("aria-label"))).toEqual([
      "Anna",
    ]);
    fireEvent.pointerUp(screen.getByRole("cell", { name: "Anna" }), {
      pointerType: "touch",
      pointerId: 1,
    });
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(screen.queryAllByRole("menu")).toHaveLength(0);

    press(screen.getByText("Name"), 2);
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(screen.getAllByRole("menu").map((menu) => menu.getAttribute("aria-label"))).toEqual([
      "Orders, Panel · Stat",
    ]);
  });

  it("end the press for all of them when a second finger lands on the outer element", () => {
    vi.useFakeTimers();
    render(<Nested />);
    press(screen.getByRole("cell", { name: "Anna" }), 1);
    fireEvent.pointerDown(screen.getByText("Total"), {
      pointerType: "touch",
      pointerId: 2,
      isPrimary: false,
      clientX: 40,
      clientY: 40,
    });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(screen.queryAllByRole("menu")).toHaveLength(0);
  });

  it("end the press when a second finger lands anywhere on the page", () => {
    vi.useFakeTimers();
    render(<Nested />);
    press(screen.getByRole("cell", { name: "Anna" }), 1);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Elsewhere" }), {
      pointerType: "touch",
      pointerId: 2,
      isPrimary: false,
    });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(screen.queryAllByRole("menu")).toHaveLength(0);
  });

  it("open no menu when what was pressed goes away during the press", () => {
    vi.useFakeTimers();
    const { rerender } = render(<Nested />);
    press(screen.getByRole("cell", { name: "Anna" }), 1);
    // The table is drawn anew without the row: the finger rests on something else now.
    rerender(<Nested table={false} />);
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(screen.queryAllByRole("menu")).toHaveLength(0);
  });

  it("end the press cleanly when every trigger goes away during it", () => {
    vi.useFakeTimers();
    const removed = vi.spyOn(document, "removeEventListener");
    const { rerender } = render(<Nested />);
    press(screen.getByRole("cell", { name: "Anna" }), 1);
    // The whole panel goes away (another dashboard opens): both triggers with it.
    rerender(<p>Another page</p>);
    // The page-wide listener for a second finger is gone with the press, before its time is up.
    expect(
      removed.mock.calls.some(([type, , capture]) => type === "pointerdown" && capture === true),
    ).toBe(true);
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(screen.queryAllByRole("menu")).toHaveLength(0);
    removed.mockRestore();
  });

  it("forget a finger whose lift they never saw", () => {
    vi.useFakeTimers();
    render(<Nested />);
    // The first finger lifts outside (no pointerup here); the next first finger still presses.
    press(screen.getByRole("cell", { name: "Anna" }), 1);
    fireEvent.pointerMove(screen.getByRole("cell", { name: "Anna" }), {
      pointerType: "touch",
      pointerId: 1,
      clientX: 60,
      clientY: 60,
    });
    press(screen.getByRole("cell", { name: "Anna" }), 2);
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(screen.getByRole("menu", { name: "Anna" })).toBeTruthy();
  });
});

describe("menu sections", () => {
  it("groups labelled sections, keeps others as they are, and separates the ones there", () => {
    const one = { key: "a", label: "A", onSelect: vi.fn() };
    const two = { key: "b", label: "B", onSelect: vi.fn() };
    expect(
      menuInGroups([
        { key: "links", entries: [] },
        { key: "open", label: "Open", entries: [one] },
        { key: "empty", label: "Empty", entries: [] },
        { key: "remove", entries: [two] },
      ]),
    ).toEqual([
      { kind: "group", key: "open", label: "Open", entries: [one] },
      { kind: "separator", key: "remove:separator" },
      two,
    ]);
  });
});

/** A list of three rows with a header, the middle one without a menu, and a list key of its own. */
function RowList({ onListKey = vi.fn() }: { onListKey?: () => void }) {
  const chosen = (name: string) => () => opened(name);
  const menu = useRowContextMenu((key) =>
    key === "b"
      ? null
      : {
          title: `Row ${key}`,
          entries: [
            { key: "open", label: "Open", onSelect: chosen(key) },
            { key: "trash", label: "Trash", danger: true, onSelect: vi.fn() },
          ],
        },
  );
  return (
    <>
      <table aria-label="Rows" {...withTrigger({ onKeyDown: onListKey }, menu.trigger)}>
        <thead>
          <tr>
            <th>Name</th>
          </tr>
        </thead>
        <tbody>
          {["a", "b", "c"].map((key) => (
            <tr key={key} aria-label={`Row ${key}`} {...menu.row(key)}>
              <td>
                <a href={`/rows/${key}`}>Name {key}</a>
              </td>
              <td>
                <button type="button" aria-haspopup="menu">
                  More {key}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ContextMenu {...menu.props} />
    </>
  );
}

const opened = vi.fn();
const rowMenu = (key: string) => screen.queryByRole("menu", { name: `Row ${key}` });

describe("a list's row menus", () => {
  it("open for the row under the pointer, tint it and leave the header to the browser", async () => {
    const user = userEvent.setup();
    render(<RowList />);
    const event = fireEvent.contextMenu(screen.getByText("Name c"), { clientX: 10, clientY: 10 });
    expect(event).toBe(false);
    expect(rowMenu("c")).not.toBeNull();
    expect(screen.getByRole("row", { name: "Row c" }).hasAttribute("data-menu-open")).toBe(true);
    expect(screen.getByRole("row", { name: "Row a" }).hasAttribute("data-menu-open")).toBe(false);
    await user.keyboard("{Enter}");
    expect(opened).toHaveBeenCalledWith("c");
    // After a right click the focus goes to the row's "…".
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More c" }));
    expect(screen.getByRole("row", { name: "Row c" }).hasAttribute("data-menu-open")).toBe(false);

    // The header and a row without entries keep the browser's menu.
    expect(fireEvent.contextMenu(screen.getByText("Name"))).toBe(true);
    expect(fireEvent.contextMenu(screen.getByText("Name b"))).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("open from Shift+F10 and the menu key on a row's link, with the list's own keys kept", async () => {
    const user = userEvent.setup();
    const onListKey = vi.fn();
    render(<RowList onListKey={onListKey} />);
    const link = screen.getByRole("link", { name: "Name a" });
    link.focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    expect(rowMenu("a")?.getAttribute("data-via")).toBe("keyboard");
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(link);
    fireEvent.keyDown(link, { key: "ContextMenu" });
    expect(rowMenu("a")).not.toBeNull();
    await user.keyboard("{Escape}");
    // The list's arrow keys still run.
    fireEvent.keyDown(link, { key: "ArrowDown" });
    expect(onListKey).toHaveBeenCalled();
  });

  it("open from a long press on a row", () => {
    vi.useFakeTimers();
    render(<RowList />);
    const cell = screen.getByText("Name a");
    fireEvent.pointerDown(cell, { pointerType: "touch", pointerId: 1, clientX: 5, clientY: 5 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(rowMenu("a")?.getAttribute("data-via")).toBe("touch");
    fireEvent.pointerUp(cell, { pointerType: "touch", pointerId: 1 });
  });
});
