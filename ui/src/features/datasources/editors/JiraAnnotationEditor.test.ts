import { describe, expect, it } from "vitest";
import { marksFromFrames } from "../../dashboards/annotations";
import { effectiveMapping, splitTags } from "./JiraAnnotationEditor";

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
