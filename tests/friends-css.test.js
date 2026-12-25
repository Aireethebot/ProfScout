// Room for names in the friends week and the top bar. Both are widths in the
// stylesheet, so this reads the sheet; a browser check measured the results.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { cssRules } from "./helpers.js";

const css = readFileSync(new URL("../css/refresh.css", import.meta.url), "utf8");

test("a day in the friends week widens with the classes side by side in it", () => {
  assert.match(css, /\.fr-week \.cal-col { min-width: calc\(6rem \* var\(--fr-split, 2\)\); }/);
});

test("the top bar gives the search box room between a phone and a tablet", () => {
  const band = css.search(/@media \(min-width: 600\.02px\) and \(max-width: 46rem\)/);
  assert.ok(band > 0, "no rule for the widths just over a phone");
  const start = css.indexOf("{", band) + 1;
  const rule = cssRules(css.slice(start, css.indexOf("@media", start)), "the band over a phone");
  assert.equal(rule(".topbar").gap, "8px");
});
