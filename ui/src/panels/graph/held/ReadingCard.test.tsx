import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Reading } from "../../../features/datasources/reading";
import { QUIET_MS, ReadingCardBody } from "./ReadingCard";

vi.mock("../../../i18n/i18n", () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params === undefined ? key : `${key} ${JSON.stringify(params)}`,
    language: "en",
  }),
}));

function reading(over: Partial<Reading> = {}): Reading {
  return {
    started: 0,
    lastLine: 900,
    progress: {
      nodes: 38_200,
      edges: 171_400,
      ms: 4_100,
      groups: [
        { caption: "Kunde", nodes: 29_950 },
        { caption: "Produkt", nodes: 7_340 },
        { caption: "", nodes: 3 },
        { caption: "Lieferant", nodes: 815 },
        { caption: "Kategorie", nodes: 95 },
      ],
    },
    stopped: false,
    stop: vi.fn(),
    ...over,
  };
}

describe("the reading card", () => {
  it("shows the counts and the largest groups, and stops with Abbrechen or Esc", () => {
    const read = reading();
    render(<ReadingCardBody reading={read} now={1_000} />);
    expect(
      screen.getByText(
        'graphCanvas.reading.counts {"nodes":"38,200","edges":"171,400","seconds":"4.1"}',
      ),
    ).toBeTruthy();
    // At most four groups; one without a label is named as such.
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(within(screen.getByRole("list")).getByText("graphCanvas.held.noLabel")).toBeTruthy();
    expect(screen.queryByText("graphCanvas.reading.quiet")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "graphCanvas.reading.stop" }));
    expect(read.stop).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole("button", { name: "graphCanvas.reading.stop" }), {
      key: "Escape",
    });
    expect(read.stop).toHaveBeenCalledTimes(2);
  });

  it("draws the groups as discs that keep their places, joined by their bundles", () => {
    const groups = [
      { id: "g:Kunde", caption: "Kunde", nodes: 29_950, inner: 1_200 },
      { id: "g:Produkt", caption: "Produkt", nodes: 7_340 },
    ];
    const bundles = [{ from: "g:Kunde", to: "g:Produkt", edges: 40_000 }];
    const first = reading({ progress: { nodes: 1, edges: 1, ms: 1, groups, bundles } });
    const { container, rerender } = render(<ReadingCardBody reading={first} now={1_000} />);
    const discs = screen.getByRole("img", { name: /graphCanvas.reading.discs/ });
    expect(discs.querySelectorAll("circle")).toHaveLength(2);
    expect(discs.querySelectorAll("line")).toHaveLength(1);
    expect(within(discs).getByText(/graphCanvas.reading.inside/)).toBeTruthy();
    const kundeAt = container.querySelector(".graph-reading__disc--1 circle")?.getAttribute("cx");
    // Produkt grows past Kunde: Kunde keeps its place and its colour.
    const later = reading({
      progress: {
        nodes: 2,
        edges: 2,
        ms: 2,
        groups: [
          { id: "g:Produkt", caption: "Produkt", nodes: 90_000 },
          groups[0] as (typeof groups)[0],
        ],
        bundles,
      },
    });
    rerender(<ReadingCardBody reading={later} now={1_200} />);
    const kunde = container.querySelector(".graph-reading__disc--1");
    expect(kunde?.textContent).toContain("Kunde");
    expect(kunde?.querySelector("circle")?.getAttribute("cx")).toBe(kundeAt);
  });

  it("says when no line came for a while and when it is stopping", () => {
    render(
      <ReadingCardBody reading={reading({ lastLine: 0, stopped: true })} now={QUIET_MS + 1} />,
    );
    // A stopped read says nothing of a proxy; its button waits.
    expect(screen.queryByText("graphCanvas.reading.quiet")).toBeNull();
    const button = screen.getByRole("button", { name: "graphCanvas.reading.stopping" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("names a proxy that holds the answer back", () => {
    render(<ReadingCardBody reading={reading({ lastLine: 0 })} now={QUIET_MS + 1} />);
    expect(screen.getByText("graphCanvas.reading.quiet")).toBeTruthy();
  });
});
