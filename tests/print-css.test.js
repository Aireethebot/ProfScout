// What prints is all in one block of the stylesheet, so this reads it. Real
// PDFs were looked at by eye when each rule was added.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../css/refresh.css", import.meta.url), "utf8");
const print = css.slice(css.indexOf("@media print"));
const hidden = print.match(/\.topbar,[^{]*(?={ display: none; })/)[0].split(",").map((one) => one.trim());

test("a printed week shrinks to its page and gives course names the room", () => {
  assert.match(print, /\.cal {[^}]*zoom: var\(--cal-print, 1\)/);
  assert.match(print, /\.cal-rate, \.cal-seats { display: none; }/);
});

test("the open section prints after the results, but not after a schedule", () => {
  assert.match(print, /\.app:not\(\[data-view="detail"\]\):has\(\.plan-item, \.detail-idle\) \.detail { display: none; }/);
});

test("a printed friends week says whose letter is whose", () => {
  assert.ok(!hidden.includes(".fr-people"));
  for (const control of [".fr-remove", ".fr-add", ".fr-status", ".d-act"]) assert.ok(hidden.includes(control), control);
});

test("colours that carry meaning are printed", () => {
  const kept = print.match(/\.grade-chart,[^{]*(?={ print-color-adjust: exact)/)[0];
  for (const part of [".bar i", ".spread i", ".fr-dot", ".course-code"]) assert.ok(kept.includes(part), part);
});

test("the results are not a grid in print, where Firefox cuts a row in two", () => {
  assert.match(print, /\.results { display: flex; flex-direction: column; }/);
});
