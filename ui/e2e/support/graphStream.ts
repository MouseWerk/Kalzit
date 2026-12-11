import type { Route } from "@playwright/test";
import type { QueryResponse } from "../../src/api/generated/shapes";
import { streamLines } from "../../src/features/datasources/test/streamLines";

/**
 * Graph panels and Explore read graph queries as a stream (`POST …/query/stream`, board
 * Graph087). Specs that answer them without a database write the answer `POST …/query` would
 * have given and fulfil the stream with its lines here.
 */
export function fulfillStream(route: Route, response: QueryResponse): Promise<void> {
  return route.fulfill({
    status: 200,
    contentType: "application/x-ndjson",
    body: streamLines(response),
  });
}

/** Fulfils a stream route with lines as they are (a held result, a stop). */
export function fulfillLines(route: Route, lines: readonly unknown[]): Promise<void> {
  return route.fulfill({
    status: 200,
    contentType: "application/x-ndjson",
    body: lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
  });
}
