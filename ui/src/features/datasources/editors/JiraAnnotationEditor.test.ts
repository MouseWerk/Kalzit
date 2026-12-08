import { afterEach, describe, expect, it } from "vitest";
import { dateLocaleFor } from "../../../lib/regionalFormat";
import { setTimeZone } from "../../../lib/timeSettings";
import { annotationEnd, annotationWhen } from "../../../panels/annotations";
import { marksFromFrames } from "../../dashboards/annotations";
import { effectiveMapping, hasTimeFilter, splitTags } from "./JiraAnnotationEditor";

describe("effectiveMapping", () => {
  it("shows the template's mapping when the query names none", () => {
    expect(effectiveMapping({ result: "versions", jql: "", project: "SHOP" })).toEqual({
      time: "releaseDate",
      end: "",
      text: "{name}: {description}",
      tags: ["release", "{project}"],
    });
    expect(effectiveMapping({ result: "events", jql: "" })).toEqual({
      time: "created",
      end: "resolutiondate",
      openUntilNow: true,
      text: "{key} {summary}",
      tags: ["{labels}", "{priority}"],
    });
  });

  it("keeps the query's own parts; an own time without an end is a point", () => {
    expect(
      effectiveMapping({ result: "events", jql: "", mapping: { time: "updated", text: "{key}" } }),
    ).toEqual({
      time: "updated",
      end: "",
      openUntilNow: true,
      text: "{key}",
      tags: ["{labels}", "{priority}"],
    });
  });
});

describe("splitTags", () => {
  it("trims and drops empty and repeated tags", () => {
    expect(splitTags("release, {project},, release ")).toEqual(["release", "{project}"]);
  });
});

describe("marks of a Jira annotation query", () => {
  it("carry the link into Jira and mark dates as all day", () => {
    const marks = marksFromFrames(
      [
        {
          fields: [
            { name: "time", type: "date", values: [Date.UTC(2026, 11, 2)] },
            { name: "timeEnd", type: "time", values: [null] },
            { name: "text", type: "string", values: ["2026.49: Checkout"] },
            { name: "tags", type: "json", values: [["release", "SHOP"]] },
            { name: "name", type: "string", values: ["2026.49"] },
            {
              name: "link",
              type: "string",
              values: ["https://jira.example/projects/SHOP/versions/101"],
            },
          ],
        },
        {
          fields: [
            { name: "time", type: "time", values: [1, 2] },
            { name: "text", type: "string", values: ["a", "b"] },
            { name: "link", type: "string", values: ["javascript:alert(1)", ""] },
          ],
        },
      ],
      { id: "q", name: "Releases", datasourceId: "ds", query: null, enabled: true },
    );
    expect(marks[0]).toMatchObject({
      text: "2026.49: Checkout",
      tags: ["release", "SHOP"],
      allDay: true,
      link: "https://jira.example/projects/SHOP/versions/101",
      timeEnd: null,
    });
    // Only http and https addresses become links; a time is no day.
    expect(marks[1]?.link).toBeUndefined();
    expect(marks[1]?.allDay).toBeUndefined();
    expect(marks[2]?.link).toBeUndefined();
  });
});

describe("days and links of annotation marks", () => {
  afterEach(() => setTimeZone(null));
  const query = { id: "q", name: "Issues", datasourceId: "ds", query: null, enabled: true };

  it("puts a date end on the dashboard's wall clock like the start", () => {
    setTimeZone("America/New_York");
    const [mark] = marksFromFrames(
      [
        {
          fields: [
            { name: "time", type: "date", values: [Date.UTC(2026, 11, 2)] },
            { name: "timeEnd", type: "date", values: [Date.UTC(2026, 11, 9)] },
            { name: "text", type: "string", values: ["OPS-1"] },
          ],
        },
      ],
      query,
    );
    // Midnight in New York is 05:00 UTC in December.
    expect(mark?.time).toBe(Date.UTC(2026, 11, 2, 5));
    expect(mark?.timeEnd).toBe(Date.UTC(2026, 11, 9, 5));
  });

  it("reads an all-day mark as its own day in the dashboard's zone", () => {
    setTimeZone("America/Los_Angeles");
    // The day's midnight in Los Angeles, 08:00 UTC; a zone east of it must not move the day.
    const mark = {
      time: Date.UTC(2026, 11, 2, 8),
      timeEnd: Date.UTC(2026, 11, 9, 8),
      allDay: true,
    };
    const british = dateLocaleFor("en", "en-GB");
    expect(annotationWhen(mark, british, "all day")).toBe("02/12/2026, all day");
    expect(annotationEnd(mark, british)).toBe("09/12/2026");
    // The browser's zone is not asked: in Honolulu the same instant is still the day before.
    expect(annotationWhen(mark, british, "all day", "Pacific/Honolulu")).toBe(
      "01/12/2026, all day",
    );
    // The regional format decides the order, apart from the language.
    expect(annotationWhen(mark, dateLocaleFor("en", "iso"), "all day")).toBe("2026-12-02, all day");
    expect(annotationEnd({ ...mark, allDay: false }, dateLocaleFor("en", "de"))).toBe(
      "9.12.2026, 00:00:00",
    );
  });

  it("keeps only links that parse", () => {
    const marks = marksFromFrames(
      [
        {
          fields: [
            { name: "time", type: "time", values: [1, 2, 3] },
            { name: "text", type: "string", values: ["a", "b", "c"] },
            {
              name: "link",
              type: "string",
              values: ["http://", "https://jira.example/browse/OPS-1", "https://[bad"],
            },
          ],
        },
      ],
      query,
    );
    expect(marks.map((mark) => mark.link)).toEqual([
      undefined,
      "https://jira.example/browse/OPS-1",
      undefined,
    ]);
  });

  it("knows whether a JQL limits itself to the time range", () => {
    expect(hasTimeFilter("project = OPS AND $__timeFilter(created)")).toBe(true);
    expect(hasTimeFilter("project = OPS ORDER BY created DESC")).toBe(false);
  });
});
