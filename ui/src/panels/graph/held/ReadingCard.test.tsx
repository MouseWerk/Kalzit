import { fireEvent, render, screen } from "@testing-library/react";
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
    expect(screen.getByText("graphCanvas.held.noLabel")).toBeTruthy();
    expect(screen.queryByText("graphCanvas.reading.quiet")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "graphCanvas.reading.stop" }));
    expect(read.stop).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole("button", { name: "graphCanvas.reading.stop" }), {
      key: "Escape",
    });
    expect(read.stop).toHaveBeenCalledTimes(2);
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
