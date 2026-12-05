import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphSet } from "../../../api/generated/shapes";
import { setLanguage } from "../../../i18n/i18n";
import { setTimeZone } from "../../../lib/timeSettings";
import { evaluateFilters, filterCatalog } from "../filters/evaluate";
import { EMPTY_FILTERS } from "../filters/model";
import { DEFAULT_GRAPH_LIMITS } from "../filters/useGraphFilters";
import { buildGraphModel } from "../model";
import { timeDiff } from "./diff";
import {
  activeSource,
  barFilterOf,
  barRange,
  EMPTY_TIME_BAR,
  type TimeBarSettings,
  withBarRange,
  withDefaultSource,
} from "./model";
import { type BarRange, TimeBar, type TimeChange } from "./TimeBar";

/** Six purchases, one a month from January to June 2026. */
const SHOP: GraphSet = {
  nodes: [
    { id: "c1", labels: ["Kunde"], properties: { name: "Lea" } },
    ...[1, 2, 3, 4, 5, 6].map((m) => ({
      id: `p${m}`,
      labels: ["Produkt"],
      properties: { name: `P${m}` },
    })),
  ],
  edges: [1, 2, 3, 4, 5, 6].map((m) => ({
    id: `e${m}`,
    type: "KAUFT",
    from: "c1",
    to: `p${m}`,
    properties: { am: `2026-0${m}-15` },
  })),
  schema: { labels: [], edgeTypes: [], propertyKeys: {} },
};

const model = buildGraphModel([SHOP], { nodeLimit: 100, caption: "name" });
const catalog = filterCatalog(model);
const day = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d);

/** The bar as the panel wires it: settings, the range as a filter, previews, the difference. */
function Harness({
  start = EMPTY_TIME_BAR,
  onChange,
  onPlaying,
  announce = () => undefined,
  snapshot,
}: {
  start?: TimeBarSettings;
  snapshot?: { title: string | null; onPick: () => void; onEnd: () => void };
  onChange?: (change: TimeChange, step?: string) => void;
  onPlaying?: (next: boolean) => void;
  announce?: (text: string) => void;
}) {
  const [stored, setStored] = useState(start);
  const [set, setSet] = useState(EMPTY_FILTERS);
  const [preview, setPreview] = useState<BarRange | null>(null);
  const [playing, setPlaying] = useState(false);
  const bar = withDefaultSource(stored, catalog);
  const source = activeSource(bar);
  const effective =
    source !== undefined && preview !== null ? withBarRange(set, source, preview) : set;
  const outcome = evaluateFilters(model, effective);
  const filter = barFilterOf(effective, source);
  return (
    <main>
      <TimeBar
        model={model}
        catalog={catalog}
        bar={bar}
        range={source === undefined ? {} : (preview ?? barRange(set, source))}
        following={false}
        onChange={(change, step) => {
          const next = change.bar ?? bar;
          const at = activeSource(next);
          if (change.bar !== undefined) setStored(change.bar);
          if (change.range !== undefined && at !== undefined) {
            setSet((current) => withBarRange(current, at, change.range ?? null));
          }
          onChange?.(change, step);
        }}
        onPreview={setPreview}
        report={
          filter === undefined ? null : (outcome.reports.find((r) => r.id === filter.id) ?? null)
        }
        diff={
          bar.mode === "difference" && bar.a !== undefined && bar.b !== undefined
            ? timeDiff(model, bar.sources, bar.a, bar.b)
            : null
        }
        onlyChanges={false}
        onOnlyChanges={() => undefined}
        limits={DEFAULT_GRAPH_LIMITS}
        dashboardRange={{ from: day(2026, 1, 1), to: day(2026, 7, 1) }}
        playing={playing}
        onPlaying={(next) => {
          setPlaying(next);
          onPlaying?.(next);
        }}
        announce={announce}
        focusSignal={0}
        help={null}
        snapshot={snapshot}
      />
    </main>
  );
}

beforeEach(() => {
  setLanguage("en");
  setTimeZone("UTC");
});
afterEach(() => {
  setTimeZone(null);
  vi.useRealTimers();
});

describe("the time bar", () => {
  it("draws a histogram over the result's time with a table beside it", async () => {
    render(<Harness />);
    expect(screen.getByRole("application", { name: /KAUFT/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /All time, enter exactly/ })).toBeTruthy();
    // The source's whole name, also where a narrow bar cuts it.
    const source = screen.getByRole("button", { name: /^Time from KAUFT/ });
    expect(source.title).toBe(source.textContent);
    await userEvent.click(screen.getByRole("button", { name: "Show as table" }));
    const rows = screen.getAllByRole("row");
    // A heading row and the months (or weeks) from January to June.
    expect(rows.length).toBeGreaterThan(6);
  });

  it("moves the range with the keys, one step of the history each", async () => {
    const onChange = vi.fn();
    const announce = vi.fn();
    render(<Harness onChange={onChange} announce={announce} />);
    const histogram = screen.getByRole("application", { name: /KAUFT/ });
    histogram.focus();
    await userEvent.keyboard("{End}");
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ range: expect.objectContaining({ to: expect.any(Number) }) }),
      "Time range",
    );
    await userEvent.keyboard("{ArrowLeft}");
    expect(onChange).toHaveBeenCalledTimes(2);
    // Every purchase has its day: nothing counts as without a time.
    expect(screen.getByText(/of 6 edges in the range/).textContent).not.toMatch(/without/);
    expect(announce).toHaveBeenLastCalledWith(expect.stringMatching(/^Time range .+ of \d+ edges/));
    // Escape clears the range: everything again.
    await userEvent.keyboard("{Escape}");
    expect(onChange).toHaveBeenLastCalledWith({ range: null }, "Time range");
    expect(screen.getByRole("button", { name: /All time, enter exactly/ })).toBeTruthy();
  });

  it("switches to a date and to the difference of two dates", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: "Date" }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ bar: expect.objectContaining({ mode: "date" }) }),
      "Date",
    );
    await userEvent.click(screen.getByRole("button", { name: "Difference" }));
    const [change] = onChange.mock.lastCall as [TimeChange];
    expect(change.range).toBeNull();
    expect(change.bar?.mode).toBe("difference");
    expect(change.bar?.a).toBeTypeOf("number");
    expect(screen.getByText(/new \d+ · removed \d+ · changed \d+/)).toBeTruthy();
    // Playing has no meaning for a difference.
    expect((screen.getByRole("button", { name: "Play" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("offers a saved exploration's snapshot as A in place of a date", async () => {
    const onPick = vi.fn();
    const onEnd = vi.fn();
    const { rerender } = render(<Harness snapshot={{ title: null, onPick, onEnd }} />);
    // Only the difference compares: no choice in the range.
    expect(screen.queryByRole("button", { name: "Snapshot as A…" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Difference" }));
    await userEvent.click(screen.getByRole("button", { name: "Snapshot as A…" }));
    expect(onPick).toHaveBeenCalledTimes(1);
    // While one is compared it stands for A, and the dates come back on request.
    rerender(<Harness snapshot={{ title: "Stand 2. Jun", onPick, onEnd }} />);
    expect(screen.getByText("A = snapshot “Stand 2. Jun”, B = now")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Dates as A and B" }));
    expect(onEnd).toHaveBeenCalledTimes(1);
    // Without snapshots to choose there is no choice.
    rerender(<Harness />);
    expect(screen.queryByRole("button", { name: "Snapshot as A…" })).toBeNull();
  });

  it("plays one step per second at 1× and stops at the end", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const onPlaying = vi.fn();
    const announce = vi.fn();
    render(<Harness onPlaying={onPlaying} announce={announce} />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Play" }));
    expect(onPlaying).toHaveBeenLastCalledWith(true);
    expect(announce).toHaveBeenCalledWith(expect.stringMatching(/^Playing, 1×/));
    expect(screen.getByRole("button", { name: "Pause" }).getAttribute("aria-pressed")).toBe("true");
    // Where the playback stands, beside the range.
    expect(screen.getByText(/^playing · step 1 of \d+$/)).toBeTruthy();
    // One second, one step: the bar draws each before the next.
    for (let second = 0; second < 60 && onPlaying.mock.lastCall?.[0] !== false; second++) {
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
    }
    expect(onPlaying).toHaveBeenLastCalledWith(false);
    expect(announce).toHaveBeenCalledWith("Playback reached the end.");
  });

  it("says when the result has no time at all", () => {
    const bare = buildGraphModel(
      [{ ...SHOP, edges: SHOP.edges.map((e) => ({ ...e, properties: {} })) }],
      { nodeLimit: 100, caption: "" },
    );
    render(
      <TimeBar
        model={bare}
        catalog={filterCatalog(bare)}
        bar={EMPTY_TIME_BAR}
        range={{}}
        following={false}
        onChange={() => undefined}
        onPreview={() => undefined}
        report={null}
        diff={null}
        onlyChanges={false}
        onOnlyChanges={() => undefined}
        limits={DEFAULT_GRAPH_LIMITS}
        dashboardRange={null}
        playing={false}
        onPlaying={() => undefined}
        announce={() => undefined}
        focusSignal={0}
        help={null}
      />,
    );
    expect(screen.getByText(/Nothing in this result has a time/)).toBeTruthy();
  });

  it("reads a time that stands as text with a format, from the empty state", async () => {
    const asText = buildGraphModel(
      [
        {
          ...SHOP,
          edges: SHOP.edges.map((e, i) => ({ ...e, properties: { tag: `15.0${i + 1}.2026` } })),
        },
      ],
      { nodeLimit: 100, caption: "name" },
    );
    const onChange = vi.fn();
    render(
      <TimeBar
        model={asText}
        catalog={filterCatalog(asText)}
        bar={EMPTY_TIME_BAR}
        range={{}}
        following={false}
        onChange={onChange}
        onPreview={() => undefined}
        report={null}
        diff={null}
        onlyChanges={false}
        onOnlyChanges={() => undefined}
        limits={DEFAULT_GRAPH_LIMITS}
        dashboardRange={null}
        playing={false}
        onPlaying={() => undefined}
        announce={() => undefined}
        focusSignal={0}
        help={null}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Read as time…" }));
    // The format is guessed from the values, and a sample shows how the first one reads.
    const format = screen.getByRole("combobox", { name: "Format" }) as HTMLSelectElement;
    expect(format.value).toBe("DD.MM.YYYY");
    expect(
      screen.getByText(/Sample: “15.01.2026” reads as Jan 15, 2026\. 6 of 6 values readable\./),
    ).toBeTruthy();
    // A pattern of one's own is checked as it is typed.
    await userEvent.selectOptions(format, "own");
    await userEvent.type(screen.getByRole("textbox", { name: "Own format" }), "DD.MM.YY");
    expect(screen.getByText(/No time can be read this way/)).toBeTruthy();
    const apply = screen.getByRole("button", { name: "Read as time" }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    await userEvent.type(screen.getByRole("textbox", { name: "Own format" }), "YY");
    expect(apply.disabled).toBe(false);
    await userEvent.click(apply);
    const [change, step] = onChange.mock.lastCall as [TimeChange, string];
    expect(change.bar?.sources).toEqual([
      { target: { kind: "edge", type: "KAUFT" }, property: "tag", format: "DD.MM.YYYY" },
    ]);
    expect(step).toBe("Time from KAUFT · tag, read as DD.MM.YYYY");
  });
});
