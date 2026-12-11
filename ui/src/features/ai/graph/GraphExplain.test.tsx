import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiStatus } from "../../../api/generated/shapes";
import { type MessageKey, translate } from "../../../i18n/i18n";
import type { AiCallMeta } from "../calls";
import {
  ExplainButton,
  explainEntry,
  figureRow,
  type GraphAiHost,
  restOfLimit,
  sentLine,
  useGraphExplain,
} from "./GraphExplain";

const mocks = vi.hoisted(() => ({
  status: undefined as unknown,
  readable: new Set<string>(),
  stream: vi.fn(),
}));

vi.mock("../useAiStatus", async (original) => ({
  ...(await original<typeof import("../useAiStatus")>()),
  useAiStatusFor: () => {
    const status = mocks.status as AiStatus | undefined;
    return { usable: status?.enabled === true && status.usable, status };
  },
}));

// The answer card asks the organization's permissions for its links to the settings.
vi.mock("../../../org/useOrg", async (original) => ({
  ...(await original<typeof import("../../../org/useOrg")>()),
  useOrgPermissions: () => ({ isServerAdmin: false, has: () => false }),
}));

vi.mock("../source/useAiReadable", () => ({
  useAiReadableSources: () => mocks.readable,
}));

vi.mock("../calls", async (original) => ({
  ...(await original<typeof import("../calls")>()),
  streamAiCall: mocks.stream,
}));

const en = (key: MessageKey, params?: Record<string, string | number>) =>
  translate("en", key, params);

const PROVIDER = {
  id: "p1",
  name: "Lokal",
  kind: "openai",
  model: "modell-1",
  host: "llm.intern",
  scope: "server",
  endpoint: "llm.intern:11434",
  leavesNetwork: false,
  leavesNetworkEstimated: true,
  usable: true,
  noticeAcknowledged: true,
};

const READY = {
  enabled: true,
  usable: true,
  orgProvidersAllowed: true,
  noticeAcknowledged: true,
  provider: PROVIDER,
  usage: {
    requests: 3,
    tokens: 500,
    requestsLimit: 200,
    tokensLimit: 0,
    orgTokensMonth: 0,
    orgTokensMonthLimit: 0,
  },
  maxRowsToModel: 200,
  graphNotice: { scope: 1, acknowledged: 1 },
} as unknown as AiStatus;

const HOST: GraphAiHost = {
  orgId: "o1",
  datasourceId: "neo",
  datasourceName: "Shop-Graph",
  run: () => ({
    query: { refId: "A", datasourceId: "neo", query: { cypher: "MATCH (n) RETURN n" } },
    timeRange: { from: 1, to: 2 },
    variables: {},
  }),
};

function Harness({ host }: { host: GraphAiHost | undefined }) {
  const explain = useGraphExplain(host, false);
  return (
    <>
      <ExplainButton
        explain={explain}
        target={() => ({ kind: "selection", nodes: ["a"], edges: [] })}
      />
      {explain.wrap(<p>Properties of a</p>)}
      {explain.parts}
    </>
  );
}

function renderHarness(host: GraphAiHost | undefined = HOST) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness host={host} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.status = undefined;
  mocks.readable = new Set();
  mocks.stream.mockReset();
  mocks.stream.mockImplementation(async (_org, _call, _lang, handlers) => {
    handlers.onMeta({
      provider: { name: "Lokal", kind: "openai", model: "modell-1", host: "llm.intern" },
      target: "selection",
      figures: [{ key: "degree", value: 7, rank: 1, of: 23 }],
    });
    handlers.onText("Der Knoten verbindet sieben Konten.");
    handlers.onDone({ usage: { inputTokens: 1420, outputTokens: 96 } });
  });
});

describe("Erklären on the graph: entry states", () => {
  it("is hidden without a page that offers it or without a usable provider", () => {
    expect(explainEntry(READY, new Set(["neo"]), undefined, false, en).entry).toBe("hidden");
    expect(explainEntry(undefined, new Set(["neo"]), HOST, false, en).entry).toBe("hidden");
    const off = { ...READY, usable: false } as AiStatus;
    expect(explainEntry(off, new Set(["neo"]), HOST, false, en).entry).toBe("hidden");
  });

  it("is locked with a reason for a closed source, a held result and a used-up limit", () => {
    const closed = explainEntry(READY, new Set(), HOST, false, en);
    expect(closed.entry).toBe("locked");
    expect(closed.reason).toContain("Shop-Graph");
    expect(explainEntry(READY, new Set(["neo"]), HOST, true, en).entry).toBe("locked");
    const used = {
      ...READY,
      usage: { ...READY.usage, requests: 200 },
    } as AiStatus;
    const limit = explainEntry(used, new Set(["neo"]), HOST, false, en);
    expect(limit.entry).toBe("locked");
    expect(limit.reason).toContain("200");
    expect(explainEntry(READY, new Set(["neo"]), HOST, false, en)).toEqual({
      entry: "ready",
      reason: undefined,
    });
  });

  it("renders no button and no hint without a provider", () => {
    renderHarness();
    expect(screen.queryByRole("button", { name: /Explain/ })).toBeNull();
    expect(screen.queryByText(/not open to AI/)).toBeNull();
  });

  it("disables the button and names the reason without the source's opt-in", () => {
    mocks.status = READY;
    renderHarness();
    const button = screen.getByRole("button", { name: /Explain/ });
    expect(button).toHaveProperty("disabled", true);
    const describedBy = button.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(describedBy)?.textContent).toContain(
      "The data source Shop-Graph is not open to AI.",
    );
  });

  it("explains a ready selection in a tab next to the properties", async () => {
    const user = userEvent.setup();
    mocks.status = READY;
    mocks.readable = new Set(["neo"]);
    renderHarness();
    expect(screen.queryByRole("tab")).toBeNull();
    await user.click(screen.getByRole("button", { name: /Explain/ }));
    expect(mocks.stream).toHaveBeenCalledTimes(1);
    const [, call] = mocks.stream.mock.calls[0] as [string, Record<string, unknown>];
    expect(call.kind).toBe("explainGraph");
    expect(call.target).toEqual({ kind: "selection", nodes: ["a"], edges: [] });
    const tabs = screen.getByRole("tablist", { name: "Properties and explanation" });
    const answerTab = within(tabs).getByRole("tab", { name: "Explanation" });
    expect(answerTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Computed by Kalzit · no AI")).toBeTruthy();
    expect(screen.getByText("7 · highest in the result")).toBeTruthy();
    const panel = screen.getByRole("tabpanel");
    // Once as the answer, once in the polite live region that reads it out.
    expect(panel.querySelector(".ai-answer__text")?.textContent).toBe(
      "Der Knoten verbindet sieben Konten.",
    );
    expect(screen.getByText("Answers can be wrong.")).toBeTruthy();
    await user.click(within(tabs).getByRole("tab", { name: "Properties" }));
    expect(screen.getByText("Properties of a")).toBeTruthy();
  });

  it("shows the graph notice first when its scope is not acknowledged", async () => {
    const user = userEvent.setup();
    mocks.status = { ...READY, graphNotice: { scope: 1, acknowledged: 0 } } as AiStatus;
    mocks.readable = new Set(["neo"]);
    renderHarness();
    await user.click(screen.getByRole("button", { name: /Explain/ }));
    const dialog = screen.getByRole("dialog", { name: "Before you use AI in the graph" });
    expect(
      within(dialog).getByText(/neighbours outside the selection only as counts/),
    ).toBeTruthy();
    expect(mocks.stream).not.toHaveBeenCalled();
  });
});

describe("Erklären on the graph: texts", () => {
  it("writes the figures as the board does", () => {
    expect(figureRow(en, "en", { key: "degree", value: 3, rank: 4, of: 23 })).toEqual({
      name: "Degree",
      value: "3 · rank 4 of 23",
    });
    expect(
      figureRow(en, "en", {
        key: "score",
        step: 1,
        measure: "pagerank",
        value: 0.118,
        rank: 1,
        of: 23,
      }),
    ).toEqual({ name: "PageRank (step 1)", value: "0.118 · rank 1 of 23" });
    expect(
      figureRow(en, "en", { key: "group", step: 2, measure: "community", size: 8, largest: true })
        .value,
    ).toBe("8 nodes · the largest");
    expect(
      figureRow(en, "en", { key: "neighbours", total: 8, byLabel: { Konto: 7, Gerät: 1 } }).value,
    ).toBe("7 Konto, 1 Gerät");
  });

  it("says what went where, what was left out and the tokens", () => {
    const meta: AiCallMeta = {
      provider: { name: "Lokal", kind: "openai", model: "m", host: "h", leavesNetwork: false },
      sent: {
        queryText: true,
        schema: { labels: 4, edgeTypes: 3, properties: 19 },
        nodes: { sent: 1, total: 1 },
        edges: { sent: 0, total: 0 },
        missing: 0,
        items: [{ kind: "node", id: "g1", properties: ["typ"] }],
        neighbours: 7,
        figures: 5,
        excluded: ["Gerät.ip"],
        restNodes: 22,
        restEdges: 30,
        figuresOnly: false,
      },
    };
    expect(sentLine(en, "en", meta, { inputTokens: 1420, outputTokens: 96 })).toBe(
      "Sent to Lokal, stays in the network: query text, schema, 1 nodes, 7 neighbours only as counts per label, 5 figures. Excluded: Gerät.ip. · Input 1,420 · output 96 tokens",
    );
  });

  it("shows the rest of the daily limit only from 80 % used", () => {
    expect(restOfLimit(READY, en, "en")).toBeUndefined();
    const near = {
      ...READY,
      usage: { ...READY.usage, tokens: 8_500, tokensLimit: 10_000 },
    } as AiStatus;
    expect(restOfLimit(near, en, "en")).toBe("1,500 tokens left for you today.");
  });
});
