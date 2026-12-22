import test from "node:test";
import assert from "node:assert/strict";

import { mountApp, settle, until } from "./dom.js";
import { stubFetch } from "./helpers.js";
import { SEATS_INDEX } from "./fixtures.js";

const professors = [["Gone", 5], ["Here", 4.9], ["Also", 4.8]].map(([lastName, avgRating], i) => ({
  legacyId: i + 1, firstName: "Pat", lastName, department: "Art", avgRating, numRatings: 60,
}));
const serve = (favorites) => stubFetch([
  [/searchableTermsV2/, { data: { data: [{ strm: "1268", descr: "Autumn 2026" }] } }],
  ["data/ratings.json", { professors }],
  ["data/seats.json", SEATS_INDEX],
  ["data/favorites.json", favorites],
  [/./, { ok: false, status: 404, json: async () => null }],
]);
const names = (page) => page.all("#w-list .w-name").map((node) => node.textContent);

test("the home page shows only favorites teaching this term", async (t) => {
  t.after(serve({ terms: { 1268: [2, 3] } }));
  const page = await mountApp();
  await until(() => names(page).length, "the favorites");
  assert.deepEqual(names(page), ["Pat Here", "Pat Also"]);
  assert.equal(page.el("#w-sub").textContent, "Teaching in Autumn 2026 · 50+ reviews each");
});

test("favorites are there when the visit started on another view", async (t) => {
  t.after(serve({ terms: { 1268: [2, 3] } }));
  const page = await mountApp({ url: "https://aireethebot.github.io/ProfScout/?term=1268&view=generator" });
  await until(() => page.el("#term").options.length > 0, "the term list");
  page.el("#view-list").click();
  await until(() => names(page).length, "the favorites");
  assert.deepEqual(names(page), ["Pat Here", "Pat Also"]);
});

test("a late file does not put the home page over the planner", async (t) => {
  for (const slow of ["data/favorites.json", "data/ratings.json"]) {
    let land;
    const gate = new Promise((resolve) => { land = resolve; });
    const restore = serve({ terms: { 1268: [2, 3] } });
    const served = globalThis.fetch;
    globalThis.fetch = async (url) => { if (String(url) === slow) await gate; return served(url); };
    try {
      const page = await mountApp();
      await until(() => page.el("#term").options.length > 0, "the term list");
      page.el("#welcome-plan").click();
      land();
      await settle();
      assert.equal(page.el("#welcome").hidden, true, `${slow} brought the home page back`);
    } finally { restore(); }
  }
});

test("without the favorites file the list makes no claim about the term", async (t) => {
  t.after(serve({ ok: false, status: 404, json: async () => null }));
  const page = await mountApp();
  await until(() => names(page).length, "the favorites");
  assert.equal(names(page).length, 3);
  assert.match(page.el("#w-sub").textContent, /availability varies by term/);
});

test("a slow favorites file never shows the wrong names first", async (t) => {
  let land;
  const gate = new Promise((resolve) => { land = resolve; });
  t.after(serve({ ok: true, status: 200, json: () => gate.then(() => ({ terms: { 1268: [2, 3] } })) }));
  const page = await mountApp();
  await until(() => page.el("#w-stats").textContent !== "", "the landing screen");
  await settle();
  assert.deepEqual(names(page), [], "drew people who may not be teaching");
  assert.equal(page.el("#w-head").hidden, true);
  land();
  await until(() => names(page).length, "the favorites");
  assert.deepEqual(names(page), ["Pat Here", "Pat Also"]);
});
