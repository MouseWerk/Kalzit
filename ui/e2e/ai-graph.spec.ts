import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Api, unique } from "./support/api";
import { t } from "./support/i18n";
import { selectOption } from "./support/select";
import { boltTarget, GRAPH_FIXTURE, serviceAddress } from "./support/services";
import { expect, test } from "./support/test";
import { fillQuery } from "./support/ui";

/*
 * "Erklären" on the graph canvas (board Graph088, frames 14, 20 and 21) against the shop graph of
 * e2e/fixtures/graph-shop.cypher and a stand-in provider: the notice of the graph functions first,
 * then E on the selection; Kalzit's figures above the answer, the line of what was sent, and "Was
 * wurde gesendet?" with the excluded field. The excluded field's values (the customers' cities)
 * never reach the provider.
 */

const STEP_MS = 15_000;
const ANA = "MATCH (c:Customer {name: 'Ana'})-[p:PLACED]->(o:Order) RETURN c, p, o";
const EXPLANATION = "Ana placed both orders of this result, so every edge here starts at her.";

/** What Chromium's software WebGL reports while Sigma draws (as in graph.spec.ts). */
const SIGMA_WEBGL_NOTICES = [
  /^warning: \[\.WebGL-0x[0-9a-f]+\]GL Driver Message \(OpenGL, Performance, GL_CLOSE_PATH_NV, High\): GPU stall due to ReadPixels/,
];

test.beforeEach(({ consoleGuard }) => {
  for (const notice of SIGMA_WEBGL_NOTICES) consoleGuard.allow(notice);
});

/**
 * A stand-in for an OpenAI-compatible provider (chat completions, streamed): "OK" for the
 * connection test, a fixed explanation for a graph, and what it was sent.
 */
async function mockProvider() {
  const prompts: string[] = [];
  const server: Server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk: Buffer) => {
      raw += chunk.toString("utf8");
    });
    request.on("end", () => {
      const body = JSON.parse(raw === "" ? "{}" : raw) as {
        messages?: { role: string; content: unknown }[];
      };
      const user = (body.messages ?? [])
        .filter((message) => message.role === "user")
        .map((message) => (typeof message.content === "string" ? message.content : ""))
        .join("\n");
      prompts.push(user);
      const text = user.includes("Explain why this part matters") ? EXPLANATION : "OK";
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`,
      );
      response.write(
        `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 420, completion_tokens: 24 } })}\n\n`,
      );
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    prompts,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Sets a server setting through the API, as the settings page does. */
async function setServerSetting(api: Api, key: string, value: unknown): Promise<void> {
  const list = (await (await api.context.get("/api/admin/settings")).json()) as {
    items: { key: string; version: number }[];
  };
  const version = list.items.find((item) => item.key === key)?.version ?? 0;
  const response = await api.context.patch(`/api/admin/settings/${key}`, {
    data: { value, version },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

test.describe("AI on the graph canvas", () => {
  test.use({ viewport: { width: 1440, height: 1100 } });

  test("explains a selection with Kalzit's figures and says what was sent", async ({ pageAs }) => {
    const address = serviceAddress("KALZIT_E2E_NEO4J");
    const mock = await mockProvider();
    // A server admin with an organization of their own: only this organization gets a provider,
    // so while AI is on here, the organizations of the other tests still show nothing of it.
    const owner = await Api.owner();
    const name = unique("Gina Graph");
    const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}@kalzit.test`;
    const password = `pw-${Math.random().toString(36).slice(2)}-e2e`;
    const root = await Api.root();
    const user = await root.post("/api/admin/users", {
      data: { name, email, password, isServerAdmin: true },
    });
    expect(user.ok(), await user.text()).toBe(true);
    const userId = ((await user.json()) as { id: string }).id;
    await root.dispose();
    const org = await owner.context.post("/api/admin/orgs", {
      data: { name: unique("Graph KI"), ownerUserId: userId },
    });
    expect(org.ok(), await org.text()).toBe(true);
    const admin = await Api.signIn(email, password);
    const sourceName = unique("Shop graph (Neo4j, AI)");

    try {
      const sourceId = await admin.createSource(
        sourceName,
        "neo4j",
        { ...boltTarget(address), user: GRAPH_FIXTURE.neo4jUser },
        { password: GRAPH_FIXTURE.neo4jPassword },
      );
      // The organization's own provider, tested on saving; AI on; the source open to AI with
      // the customers' city excluded.
      const provider = await admin.context.post(`/api/orgs/${admin.orgId}/ai/providers`, {
        data: { name: "Lokal", kind: "openai", baseUrl: mock.baseUrl, model: "modell-1" },
      });
      expect(provider.ok(), await provider.text()).toBe(true);
      await setServerSetting(owner, "ai.enabled", true);
      const access = await admin.context.put(
        `/api/orgs/${admin.orgId}/datasources/${sourceId}/ai-access`,
        { data: { readable: true, excludedFields: ["Customer.city"] } },
      );
      expect(access.ok(), await access.text()).toBe(true);

      const page = await pageAs(email, password);
      await page.goto("/explore", { timeout: STEP_MS });
      await selectOption(
        page.getByLabel(t("explore.datasource")),
        { label: sourceName },
        { timeout: STEP_MS },
      );
      await fillQuery(page, ANA);
      await page.getByRole("button", { name: t("explore.run") }).click({ timeout: STEP_MS });
      const result = page.getByRole("region", { name: t("explore.result") });
      const drawing = result.getByRole("application", { name: t("explore.result"), exact: true });
      await expect(drawing).toBeVisible({ timeout: STEP_MS });

      // F finds Ana and selects her; E explains the selection.
      await drawing.focus();
      await page.keyboard.press("f");
      const field = result.getByRole("textbox", {
        name: t("graphCanvas.search.label"),
        exact: true,
      });
      await field.fill("Ana");
      await field.press("Enter");
      await field.press("Escape");
      await expect(result.getByRole("button", { name: t("ai.graph.explain") }).first()).toBeEnabled(
        {
          timeout: STEP_MS,
        },
      );
      await drawing.focus();
      await page.keyboard.press("e");

      // The notice of the graph functions comes first, once.
      const notice = page.getByRole("dialog", { name: t("ai.graph.notice.title") });
      await expect(notice).toContainText(t("ai.graph.notice.item.neighbours"));
      await notice.getByRole("button", { name: t("ai.notice.confirm") }).click();

      // The answer in its tab: Kalzit's figures first, then the text, then what was sent.
      const tabs = result.getByRole("tablist", { name: t("ai.graph.sheet") });
      await expect(tabs.getByRole("tab", { name: t("ai.graph.tab.answer") })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(result.getByText(t("ai.graph.figures"))).toBeVisible({ timeout: STEP_MS });
      await expect(result.getByText(EXPLANATION)).toBeVisible({ timeout: STEP_MS });
      await expect(result.getByText(t("ai.graph.mayBeWrong"))).toBeVisible();
      await result.getByRole("button", { name: t("ai.graph.sent.open") }).click();
      const sent = page.getByRole("dialog", { name: t("ai.graph.dialog.title") });
      await expect(sent).toContainText("Customer.city");
      await expect(sent).toContainText(t("ai.graph.dialog.notStored"));
      await page.keyboard.press("Escape");

      // What went to the provider: the graph block, never the excluded city.
      const graphPrompt = mock.prompts.find((p) => p.includes("<kalzit:graph>")) ?? "";
      expect(graphPrompt).toContain("Ana");
      expect(graphPrompt).not.toContain("Hamburg");
      expect(graphPrompt).not.toContain("city");
    } finally {
      // AI off again, for the tests that run after this one on the same server.
      await setServerSetting(owner, "ai.enabled", false);
      await admin.dispose();
      await owner.dispose();
      await mock.close();
    }
  });
});
