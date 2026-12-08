import { describe, expect, it } from "vitest";
import type { JiraSchema } from "../api";
import { hasQuery, parseJiraQuery } from "../queryKinds";
import { cleanJiraQuery, jqlCompletions } from "./JiraQueryEditor";

const SCHEMA: JiraSchema = {
  kind: "jira",
  fields: [
    { id: "status", name: "Status", type: "status", custom: false },
    { id: "customfield_10016", name: "Story points", type: "number", custom: true },
  ],
  boards: [{ id: 7, name: "Shop", type: "scrum" }],
  projects: [{ key: "SHOP", name: "Shop" }],
};

describe("jqlCompletions", () => {
  it("offers the time macros after a dollar sign", () => {
    const found = jqlCompletions("project = SHOP AND $__t", 23, SCHEMA);
    expect(found?.options.map((o) => o.label)).toEqual(["$__timeFilter(created)", "$__to"]);
    expect(found?.from).toBe(19);
  });

  it("names custom fields as cf[id] with their Jira name", () => {
    const found = jqlCompletions("cf", 2, SCHEMA);
    expect(found?.options).toContainEqual(
      expect.objectContaining({ label: "cf[10016]", detail: "Story points" }),
    );
  });

  it("stays quiet on an empty word unless asked", () => {
    expect(jqlCompletions("project = SHOP ", 15, SCHEMA)).toBeNull();
    expect(jqlCompletions("project = SHOP ", 15, SCHEMA, true)?.options.length).toBeGreaterThan(0);
  });

  it("still offers the JQL words without a schema", () => {
    expect(jqlCompletions("ORD", 3, undefined)?.options.map((o) => o.label)).toContain("ORDER BY");
  });
});

describe("cleanJiraQuery", () => {
  it("drops the options of other result kinds and the defaults", () => {
    expect(
      cleanJiraQuery({
        result: "timeseries",
        jql: "project = SHOP",
        fields: ["summary"],
        limit: 50,
        interval: "day",
        series: ["created"],
        board: 7,
      }),
    ).toEqual({ result: "timeseries", jql: "project = SHOP", series: ["created"] });
    expect(
      cleanJiraQuery({ result: "sprints", jql: "", board: 7, sprintState: "all", limit: 10 }),
    ).toEqual({ result: "sprints", jql: "", board: 7 });
  });
});

describe("cleanJiraQuery for links and annotations", () => {
  it("keeps only the edge kinds that are turned off", () => {
    expect(
      cleanJiraQuery({
        result: "links",
        jql: "project = SHOP",
        linkEdges: true,
        hierarchy: false,
        neighbours: true,
        limit: 600,
        interval: "week",
      }),
    ).toEqual({ result: "links", jql: "project = SHOP", hierarchy: false });
  });

  it("keeps the project, the choice and the mapping of versions", () => {
    expect(
      cleanJiraQuery({
        result: "versions",
        jql: "",
        project: "SHOP",
        versions: "released",
        mapping: { time: "startDate", end: "releaseDate" },
        board: 7,
      }),
    ).toEqual({
      result: "versions",
      jql: "",
      project: "SHOP",
      mapping: { time: "startDate", end: "releaseDate" },
    });
  });
});

describe("parseJiraQuery", () => {
  it("reads the annotation mapping and drops what is no text", () => {
    expect(
      parseJiraQuery({
        result: "events",
        jql: "x",
        mapping: { time: "created", end: "", tags: ["{labels}", 3], openUntilNow: "yes" },
      }),
    ).toEqual({
      result: "events",
      jql: "x",
      mapping: { time: "created", end: "", tags: ["{labels}"] },
    });
  });

  it("falls back to issues and ignores values out of range", () => {
    expect(parseJiraQuery({ result: "write", jql: "x", limit: 20_000, board: -1 })).toEqual({
      result: "issues",
      jql: "x",
    });
  });

  it("needs JQL for issues and a board for sprints", () => {
    expect(hasQuery({ result: "issues", jql: " " }, "jira")).toBe(false);
    expect(hasQuery({ result: "sprints", jql: "" }, "jira")).toBe(false);
    expect(hasQuery({ result: "sprints", jql: "", board: 7 }, "jira")).toBe(true);
    expect(hasQuery({ result: "versions", jql: "" }, "jira")).toBe(false);
    expect(hasQuery({ result: "versions", jql: "", project: "SHOP" }, "jira")).toBe(true);
  });
});
