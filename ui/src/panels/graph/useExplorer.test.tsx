import { act, render } from "@testing-library/react";
import { Suspense, startTransition, use } from "react";
import { describe, expect, it, vi } from "vitest";
import type { GraphSet } from "../../api/generated/shapes";
import type { PanelGraph } from "../types";
import { type Explorer, type ExplorerStep, useExplorer } from "./useExplorer";

vi.mock("@tanstack/react-query", async (original) => ({
  ...(await original<typeof import("@tanstack/react-query")>()),
  useQuery: () => ({ isPending: false, data: [] }),
}));
vi.mock("../../org/useOrg", () => ({ useOrgPermissions: () => new Set<string>() }));
vi.mock("../../i18n/i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));

const RANGE = { from: 1_700_000_000_000, to: 1_700_003_600_000 };

function results(name: string): PanelGraph[] {
  const graph = {
    nodes: [{ id: name, labels: ["Customer"], properties: {} }],
    edges: [],
    schema: { labels: [], edgeTypes: [], propertyKeys: {} },
  } as unknown as GraphSet;
  return [{ refId: "A", datasourceId: "ds", graph } as unknown as PanelGraph];
}

const STEP: Omit<ExplorerStep, "id"> = {
  nodeId: "a",
  caption: "Ana",
  graph: results("b")[0]?.graph as GraphSet,
  loaded: 1,
  skipped: 0,
  total: 1,
  settings: { limit: 25, types: [], direction: "both" },
};

let seen: Explorer | null = null;
function Probe({ graphs }: { graphs: PanelGraph[] }) {
  seen = useExplorer("org", graphs, RANGE, 25);
  return <span data-testid="steps">{seen.steps.length}</span>;
}

function Wait({ until }: { until: Promise<void> | null }) {
  if (until !== null) use(until);
  return null;
}

function Screen({ graphs, until }: { graphs: PanelGraph[]; until: Promise<void> | null }) {
  return (
    <Suspense fallback={null}>
      <Probe graphs={graphs} />
      <Wait until={until} />
    </Suspense>
  );
}

const explorer = () => seen as Explorer;

describe("steps adopted from elsewhere", () => {
  it("join the results they expand", () => {
    const { getByTestId } = render(<Screen graphs={results("a")} until={null} />);
    act(() => explorer().adopt([STEP], explorer().results));
    expect(getByTestId("steps").textContent).toBe("1");
  });

  it("never join results other than the ones they expand", () => {
    const { getByTestId, rerender } = render(<Screen graphs={results("a")} until={null} />);
    const old = explorer().results;
    rerender(<Screen graphs={results("c")} until={null} />);
    expect(explorer().results).not.toBe(old);
    act(() => explorer().adopt([STEP], old));
    expect(getByTestId("steps").textContent).toBe("0");
  });

  it("are dropped when they arrive after new results rendered and before they committed", async () => {
    const { getByTestId, rerender } = render(<Screen graphs={results("a")} until={null} />);
    const shown = explorer();
    let release: () => void = () => {};
    const until = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The new results render in a transition that cannot commit yet.
    await act(async () =>
      startTransition(() => rerender(<Screen graphs={results("c")} until={until} />)),
    );
    // They rendered (the explorer started over on them) but are not on screen yet.
    expect(explorer().results).not.toBe(shown.results);
    // The answer for the old results arrives in that window.
    await act(async () => shown.adopt([STEP], shown.results));
    await act(async () => {
      release();
      await until;
    });
    expect(explorer().results).not.toBe(shown.results);
    expect(getByTestId("steps").textContent).toBe("0");
  });
});
