import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkSheet, declaredOrder, linkedSheets, topLevel } from "../../scripts/built-layers.mjs";

const LAYERS = readFileSync(resolve(import.meta.dirname, "../../public/layers.css"), "utf8");
const ORDER = declaredOrder(LAYERS);

describe("the check of the built CSS against the layer order", () => {
  it("reads the order of public/layers.css, nested layers included", () => {
    expect(ORDER).toEqual([
      "reset",
      "tokens",
      "base",
      "vendor",
      "kit",
      "shell",
      "features",
      "utilities",
      "overrides",
      "kit.parts",
      "kit.composed",
    ]);
  });

  it("splits a sheet at the top level, past comments and strings", () => {
    expect(topLevel('/* a { } */@layer a,b;@layer a{.x{content:"}"}}.y{color:red}')).toEqual([
      { prelude: "@layer a,b", body: null },
      { prelude: "@layer a", body: '.x{content:"}"}' },
      { prelude: ".y", body: "color:red" },
    ]);
  });

  it("passes a minified sheet with every rule in a known layer", () => {
    const css =
      "@layer reset,tokens,base,vendor,kit,shell,features,utilities,overrides;@layer kit.parts,kit.composed;" +
      "@font-face{font-family:x;src:url(x.woff2)}@property --a{syntax:'*';inherits:false}" +
      "@layer kit{@layer parts{.button{border:0}}}@layer kit.composed{.dialog{padding:0}}" +
      "@media (width<48rem){@layer shell{.top-bar{display:none}}}@layer features{@media print{.x{display:none}}}";
    expect(checkSheet("index.css", css, ORDER)).toEqual([]);
  });

  it("finds a rule outside every layer, also inside @media", () => {
    expect(checkSheet("a.css", ".top-bar__new{border-color:red}", ORDER)).toEqual([
      'a.css: ".top-bar__new" stands outside every layer',
    ]);
    expect(checkSheet("a.css", "@media print{.x{display:none}}", ORDER)).toEqual([
      'a.css: ".x" stands outside every layer',
    ]);
  });

  it("finds unknown and anonymous layers, layers out of order and a left @import", () => {
    expect(checkSheet("a.css", "@layer areas{.x{color:red}}", ORDER)).toEqual([
      'a.css: unknown layer "areas"',
    ]);
    expect(checkSheet("a.css", "@layer{.x{color:red}}", ORDER)).toEqual([
      'a.css: an anonymous layer ("@layer")',
    ]);
    expect(checkSheet("a.css", "@layer features,kit;", ORDER)).toEqual([
      'a.css: "@layer features,kit" names the layers out of order',
    ]);
    expect(checkSheet("a.css", '@import "uplot.css" layer(vendor);', ORDER)).toEqual([
      'a.css: an @import was left in the built sheet ("@import "uplot.css" layer(vendor)")',
    ]);
  });

  it("lists the stylesheets index.html links, in order", () => {
    const html = `<link rel="stylesheet" href="./layers.css" />
<link rel="icon" href="./favicon.svg">
<link rel="stylesheet" crossorigin href="./assets/index-BTBVj1NF.css">`;
    expect(linkedSheets(html)).toEqual(["./layers.css", "./assets/index-BTBVj1NF.css"]);
  });
});
