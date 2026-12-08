import { describe, expect, it } from "vitest";
import {
  cleanJiraSettings,
  newJiraSettings,
  splitLabels,
  unknownPlaceholders,
} from "./JiraContactForm";

describe("Jira contact point form", () => {
  it("splits labels on commas and spaces, without empty or repeated ones", () => {
    expect(splitLabels(" kalzit, betrieb  kalzit,,lager ")).toEqual(["kalzit", "betrieb", "lager"]);
    expect(splitLabels("")).toEqual([]);
  });

  it("names only placeholders that are not on the list", () => {
    expect(unknownPlaceholders("[Kalzit] {group}: {count} {label.severity} {org}")).toEqual([]);
    expect(unknownPlaceholders("{state} {value} {label.} {value}")).toEqual([
      "{value}",
      "{label.}",
    ]);
  });

  it("starts in the language of its messages", () => {
    expect(newJiraSettings("de").summary).toBe("[Kalzit] {group}: {count} feuern");
    expect(newJiraSettings("en").summary).toBe("[Kalzit] {group}: {count} firing");
  });

  it("sends the settings without empty optional parts", () => {
    const clean = cleanJiraSettings({
      ...newJiraSettings("en"),
      deployment: "datacenter",
      url: " https://jira.example.test ",
      email: "left@example.test",
      project: " ops ",
      issueType: "10001",
      intro: "  ",
      priorities: [
        { value: "critical", id: "1", name: "Highest" },
        { value: "", id: "2", name: "High" },
      ],
      onResolve: "comment",
      resolveStatus: { id: "31", name: "Done" },
      fields: [{ id: "customfield_1", name: "Team", kind: "text", value: " " }],
    });
    expect(clean).toEqual({
      deployment: "datacenter",
      url: "https://jira.example.test",
      project: "OPS",
      issueType: "10001",
      summary: "[Kalzit] {group}: {count} firing",
      labels: ["kalzit"],
      priorityLabel: "severity",
      priorities: [{ value: "critical", id: "1", name: "Highest" }],
      onResolve: "comment",
    });
  });

  it("keeps the status only for a transition", () => {
    const clean = cleanJiraSettings({
      ...newJiraSettings("de"),
      url: "https://x.atlassian.net",
      email: "bot@example.test",
      project: "OPS",
      issueType: "10001",
      onResolve: "transition",
      resolveStatus: { id: "31", name: "Done" },
    });
    expect(clean.email).toBe("bot@example.test");
    expect(clean.resolveStatus).toEqual({ id: "31", name: "Done" });
  });
});
