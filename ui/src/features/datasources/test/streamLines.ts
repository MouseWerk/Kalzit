import type { GraphSet, QueryResponse } from "../../../api/generated/shapes";

/**
 * Graph panels and Explore read graph queries as a stream (`POST …/query/stream`, board
 * Graph087). Fakes and specs that answer them without a database write the answer `POST …/query`
 * would have given and turn it into the stream's lines here: a graph as its `start`, `nodes`,
 * `edges` and `end` lines, every other outcome as one `result` or `error` line, then `done`.
 */
export function streamLines(response: QueryResponse): string {
  const lines: unknown[] = [];
  for (const [refId, outcome] of Object.entries(response.results)) {
    if (outcome === undefined) continue;
    if ("error" in outcome) {
      lines.push({ type: "error", refId, error: outcome.error });
      continue;
    }
    if (outcome.result.shape !== "graph") {
      lines.push({ type: "result", refId, outcome });
      continue;
    }
    const graph: GraphSet = outcome.result.graph;
    const { result: _result, ...extra } = outcome;
    lines.push({ type: "start", refId, resultId: `r_fake_${refId}` });
    if (graph.nodes.length > 0) lines.push({ type: "nodes", refId, items: graph.nodes });
    if (graph.edges.length > 0) lines.push({ type: "edges", refId, items: graph.edges });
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
      schema: graph.schema,
      held: false,
      ...(graph.truncated === undefined ? {} : { truncated: graph.truncated }),
      ...extra,
    });
  }
  lines.push({ type: "done" });
  return lines.map((line) => `${JSON.stringify(line)}\n`).join("");
}
