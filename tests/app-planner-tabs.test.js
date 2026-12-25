// The planner in two tabs. Another tab is stood in for by writing storage and
// firing the event a browser would, or by leaving the event out.

import test from "node:test";
import assert from "node:assert/strict";

import { mountApp, fire, until } from "./dom.js";
import { stubFetch } from "./helpers.js";
import { HEADSHOTS, RATING_COURSES, RATINGS, SEATS_INDEX, SEATS_TERMS } from "./fixtures.js";

const TERM = "1268";
const KEY = `profscout.planner.${TERM}`;
const course = (number) => ({ key: `CSE ${number}`, code: `CSE ${number}`, codes: [`CSE ${number}`] });
const planner = (...numbers) => JSON.stringify({ desired: numbers.map(course), preferences: {}, pins: {} });

async function planTab(t, stored = null) {
  t.after(stubFetch([
    [/searchableTermsV2/, { data: { data: [{ strm: TERM, descr: "Autumn 2026" }] } }],
    [/\/classes\/search/, { data: { totalItems: 0, totalPages: 0, courses: [] } }],
    ["data/ratings.json", RATINGS],
    ["data/ratings-courses.json", RATING_COURSES],
    ["data/headshots.json", HEADSHOTS],
    ["data/seats.json", SEATS_INDEX],
    [`data/seats-${TERM}.json`, SEATS_TERMS[TERM]],
    [`data/trend-${TERM}.json`, { ok: false, status: 404, json: async () => null }],
  ]));
  const before = globalThis.localStorage;
  t.after(() => { globalThis.localStorage = before; });
  const values = new Map(stored ? [[KEY, stored]] : []);
  const store = { writes: 0, getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { if (key === KEY) store.writes += 1; values.set(key, value); } };
  globalThis.localStorage = store;
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&view=generator` });
  await until(() => page.el("#gen-course"), "the planner");
  const chips = () => page.all(".gen-course-chip").map((chip) => /CSE \d+/.exec(chip.textContent)?.[0]);
  return { page, store, values, chips };
}

test("looking at the planner again takes the courses another tab added, and erases none", async (t) => {
  const { page, store, values, chips } = await planTab(t);
  page.el("#view-schedule").click();
  values.set(KEY, planner("2221", "2231"));
  page.el("#view-plan").click();
  assert.deepEqual(chips(), ["CSE 2221", "CSE 2231"]);
  assert.equal(values.get(KEY), planner("2221", "2231"));
  assert.equal(store.writes, 0, "nothing was changed here, so nothing is saved");
});

test("a planner on screen follows another tab, and what is changed next keeps both", async (t) => {
  const { page, values, chips } = await planTab(t, planner("2221"));
  assert.deepEqual(chips(), ["CSE 2221"]);
  page.el("#gen-course").value = "CSE 24";
  values.set(KEY, planner("2221", "2231", "2321"));
  fire(page.window, "storage", { key: KEY });
  assert.deepEqual(chips(), ["CSE 2221", "CSE 2231", "CSE 2321"]);
  assert.equal(page.el("#gen-course").value, "CSE 24", "what is being typed stays");
  page.el(".gen-course-chip").click();
  assert.deepEqual(JSON.parse(values.get(KEY)).desired.map((one) => one.key), ["CSE 2231", "CSE 2321"]);
});

test("another term's planner changing leaves this one alone", async (t) => {
  const { page, values, store, chips } = await planTab(t, planner("2221"));
  values.set("profscout.planner.1272", planner("9999"));
  fire(page.window, "storage", { key: "profscout.planner.1272" });
  assert.deepEqual(chips(), ["CSE 2221"]);
  assert.equal(store.writes, 0);
});
