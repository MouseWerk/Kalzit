import type { QueryOutcome, QueryResponse } from "../api/generated/shapes";

/**
 * The streamed form of a fake query answer (`…/query/stream`, docs/api/datasources.md,
 * "Streamed graph queries"): the JSON answer of `…/query` written as the server's JSON lines. A
 * refusal stays as it is.
 */
export async function queryLines(answer: Response): Promise<Response> {
  if (!answer.ok) {
    return answer;
  }
  const response = (await answer.json()) as QueryResponse;
  const lines: unknown[] = [];
  for (const [refId, outcome] of Object.entries(response.results)) {
    lines.push(...outcomeLines(refId, outcome));
  }
  lines.push({ type: "done" });
  return new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), {
    status: 200,
    headers: { "Content-Type": "application/x-ndjson" },
  });
}

export function outcomeLines(refId: string, outcome: QueryOutcome): unknown[] {
  if ("error" in outcome) {
    return [{ type: "error", refId, error: outcome.error }];
  }
  if (outcome.result.shape !== "graph") {
    return [{ type: "result", refId, outcome }];
  }
  const { result, ...extra } = outcome;
  const graph = result.graph;
  const lines: unknown[] = [
    {
      type: "start",
      refId,
      resultId: `r_fake_${refId}`,
      limits: { nodes: 100_000, edges: 500_000 },
    },
    { type: "nodes", refId, items: graph.nodes },
    { type: "edges", refId, items: graph.edges },
  ];
  if (graph.paths !== undefined) lines.push({ type: "paths", refId, items: graph.paths });
  if (graph.suggested !== undefined) {
    lines.push({ type: "suggested", refId, items: graph.suggested });
  }
  for (const notice of graph.notices ?? []) lines.push({ type: "notice", refId, ...notice });
  lines.push({
    type: "end",
    refId,
    nodes: graph.nodes.length,
    edges: graph.edges.length,
    ms: 1,
    complete: true,
    schema: graph.schema,
    held: false,
    ...(graph.truncated === undefined ? {} : { truncated: graph.truncated }),
    ...extra,
  });
  return lines;
}
