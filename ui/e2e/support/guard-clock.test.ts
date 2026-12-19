import { describe, expect, it } from "vitest";
import { GUARD_NOW, moveQueryTimes, moveTimes } from "./guard-clock";

const REAL_NOW = Date.UTC(2026, 11, 18, 17, 4, 0);
const AHEAD = GUARD_NOW - REAL_NOW;
const HOUR = 3_600_000;

describe("the guard clock", () => {
  it("moves the server's times of the run to the fixed moment, keeping their distance", () => {
    const answer = {
      items: [{ id: "a", at: REAL_NOW - 5 * 60_000, value: 3 }],
      expiresAt: REAL_NOW + 365 * 24 * HOUR,
      nested: [[REAL_NOW]],
    };
    expect(moveTimes(answer, REAL_NOW, AHEAD)).toEqual({
      items: [{ id: "a", at: GUARD_NOW - 5 * 60_000, value: 3 }],
      expiresAt: GUARD_NOW + 365 * 24 * HOUR,
      nested: [[GUARD_NOW]],
    });
  });

  it("leaves values far from the moment alone: fixture times, counts, fractions, text", () => {
    const fixture = Date.UTC(2024, 0, 1);
    expect(
      moveTimes(
        { fixture, count: 12, share: REAL_NOW + 0.5, text: String(REAL_NOW) },
        REAL_NOW,
        AHEAD,
      ),
    ).toEqual({ fixture, count: 12, share: REAL_NOW + 0.5, text: String(REAL_NOW) });
  });

  it("moves the page's times back in a query, and leaves a query without them as it was", () => {
    const url = `http://127.0.0.1:1/api/orgs/o/alerting/history?from=${GUARD_NOW - 24 * HOUR}&to=${GUARD_NOW}&limit=200`;
    expect(moveQueryTimes(url, GUARD_NOW, -AHEAD)).toBe(
      `http://127.0.0.1:1/api/orgs/o/alerting/history?from=${REAL_NOW - 24 * HOUR}&to=${REAL_NOW}&limit=200`,
    );
    const plain = "http://127.0.0.1:1/api/orgs/o/alerting/history?limit=200";
    expect(moveQueryTimes(plain, GUARD_NOW, -AHEAD)).toBe(plain);
  });

  it("stands at a fixed moment, the same at every hour of a run", () => {
    expect(new Date(GUARD_NOW).toISOString()).toBe("2026-06-18T09:30:00.000Z");
  });
});
