// index.html preloads every module the page imports, so the browser fetches
// them in parallel instead of one import level at a time.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { moduleGraph } from "../scripts/module-graph.mjs";

test("index.html preloads exactly the modules the page imports", () => {
  const html = readFileSync("index.html", "utf8");
  const preloaded = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((m) => m[1]).sort();
  assert.deepEqual(preloaded, moduleGraph(), "run node scripts/module-graph.mjs and paste its output into index.html");
});
