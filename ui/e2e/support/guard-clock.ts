import type { BrowserContext, Route } from "@playwright/test";

/**
 * One moment for the guard walks (glitch-rules.spec.ts, layout-rules.spec.ts), so a page shows
 * the same times at every hour and on every day a run happens: a time axis whose labels are
 * wider at 12:45 than at 9:05 once let a page overflow only in the afternoon (M-29).
 *
 * The page's clock stands at GUARD_NOW. The server keeps the real time, so the times it writes
 * (Unix ms, as the API writes them) move by the same distance on their way to the page, and the
 * times the page sends (query values and JSON bodies) move back: what was created five minutes
 * before the run still shows as five minutes ago, and a range the page asks for still covers it.
 * Values far from both moments (fixture data, ids) stay as they are.
 */
export const GUARD_NOW = Date.UTC(2026, 5, 18, 9, 30, 0);

const DAY_MS = 24 * 60 * 60 * 1000;
/** Times within this distance of a moment count as times of the run ("expires in a year" too). */
const WINDOW_MS = 400 * DAY_MS;

/** Moves every integer within the window of `from` by `by`, through arrays and objects. */
export function moveTimes(value: unknown, from: number, by: number): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => moveTimes(item, from, by));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, moveTimes(item, from, by)]),
    );
  }
  return typeof value === "number" && Number.isInteger(value) && Math.abs(value - from) < WINDOW_MS
    ? value + by
    : value;
}

/** The query of a URL with its times moved, or the URL as it was when none moved. */
export function moveQueryTimes(url: string, from: number, by: number): string {
  const parsed = new URL(url);
  let moved = false;
  for (const [key, text] of [...parsed.searchParams.entries()]) {
    if (!/^\d{12,14}$/.test(text)) continue;
    const next = moveTimes(Number(text), from, by);
    if (next !== Number(text)) {
      parsed.searchParams.set(key, String(next));
      moved = true;
    }
  }
  return moved ? parsed.toString() : url;
}

/**
 * Stops the clock of every page of the context at GUARD_NOW (timers keep running) and moves the
 * times between the page and the server as described above. A stream (`text/event-stream`) and
 * answers that are not JSON pass as they are.
 */
export async function fixGuardClock(context: BrowserContext): Promise<void> {
  await context.clock.setFixedTime(GUARD_NOW);
  const realNow = Date.now();
  const ahead = GUARD_NOW - realNow;
  let closed = false;
  context.once("close", () => {
    closed = true;
  });
  await context.route(/\/api\//, async (route: Route) => {
    const request = route.request();
    if ((request.headers().accept ?? "").includes("text/event-stream")) {
      return route.fallback();
    }
    const url = moveQueryTimes(request.url(), GUARD_NOW, -ahead);
    let postData: string | undefined;
    const body = request.postData();
    if (body !== null && (request.headers()["content-type"] ?? "").includes("application/json")) {
      try {
        postData = JSON.stringify(moveTimes(JSON.parse(body), GUARD_NOW, -ahead));
      } catch {
        postData = undefined;
      }
    }
    let response: Awaited<ReturnType<Route["fetch"]>>;
    try {
      response = await route.fetch({ url, ...(postData === undefined ? {} : { postData }) });
    } catch {
      // The page went on or closed while the request was under way.
      return route.abort().catch(() => {});
    }
    if (!(response.headers()["content-type"] ?? "").includes("application/json")) {
      return route.fulfill({ response });
    }
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      if (closed) {
        return route.abort().catch(() => {});
      }
      throw error;
    }
    if (text === "") {
      return route.fulfill({ response });
    }
    return route.fulfill({ response, json: moveTimes(JSON.parse(text), realNow, ahead) });
  });
}
