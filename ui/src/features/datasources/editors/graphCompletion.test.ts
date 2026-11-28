import { describe, expect, it } from "vitest";
import { SHOP_SCHEMA } from "../../graphPatterns/test/fixtures";
import { cypherSchemaCompletions, gsqlCompletions } from "./graphCompletion";

const at = (text: string) => ({ text, cursor: text.length });
const labels = (r: ReturnType<typeof gsqlCompletions>) => r?.options.map((o) => o.label);

describe("completion after the schema per label (board Graph083, frame 17)", () => {
  it("offers the edge types leaving the label on the left first, with their ends", () => {
    const { text, cursor } = at("MATCH (k:Kunde)-[:");
    const result = cypherSchemaCompletions(text, cursor, SHOP_SCHEMA);
    expect(result?.options.map((o) => [o.label, o.detail])).toEqual([
      ["KAUFT", "→ Produkt · 15"],
      ["EMPFAHL", "→ Kunde · 3"],
      ["LIEFERT", "Lieferant → Produkt"],
    ]);
    // Arriving edges look at the other end.
    const back = at("MATCH (p:Produkt)<-[:L");
    expect(labels(cypherSchemaCompletions(back.text, back.cursor, SHOP_SCHEMA))).toEqual([
      "LIEFERT",
    ]);
  });

  it("offers only the properties of a name's label, with their types", () => {
    const { text, cursor } = at("MATCH (k:Kunde)-[e:KAUFT]->(p:Produkt)\nWHERE p.");
    const result = cypherSchemaCompletions(text, cursor, SHOP_SCHEMA);
    expect(result?.options.map((o) => [o.label, o.detail])).toEqual([
      ["name", "string"],
      ["preis", "float"],
      ["aktiv", "boolean"],
    ]);
    // A name without a label leaves it to the general completion.
    const free = at("MATCH (n) WHERE n.");
    expect(cypherSchemaCompletions(free.text, free.cursor, SHOP_SCHEMA)).toBeNull();
  });

  it("completes GSQL: types after FROM, edges with their direction, attributes, accumulators", () => {
    const from = at("INTERPRET QUERY () FOR GRAPH g { SELECT k FROM ");
    expect(labels(gsqlCompletions(from.text, from.cursor, SHOP_SCHEMA))).toEqual([
      "Kunde",
      "Produkt",
      "Lieferant",
    ]);
    const edge = at("INTERPRET QUERY () FOR GRAPH g { SELECT k FROM Kunde:k -(");
    expect(labels(gsqlCompletions(edge.text, edge.cursor, SHOP_SCHEMA))?.slice(0, 4)).toEqual([
      "KAUFT>",
      "EMPFAHL>",
      "<EMPFAHL",
      "_>",
    ]);
    const attribute = at("INTERPRET QUERY () FOR GRAPH g { SELECT k FROM Kunde:k WHERE k.");
    expect(labels(gsqlCompletions(attribute.text, attribute.cursor, SHOP_SCHEMA))).toEqual([
      "name",
      "kundennr",
    ]);
    const accumulator = at("INTERPRET QUERY () FOR GRAPH g {\n  Su");
    expect(labels(gsqlCompletions(accumulator.text, accumulator.cursor, SHOP_SCHEMA))).toEqual([
      "SumAccum<INT>",
      "SumAccum<FLOAT>",
      "SumAccum<STRING>",
    ]);
  });
});
