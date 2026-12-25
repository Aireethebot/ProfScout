// Regression. Five controls on this page delete themselves when they are
// used, and focus goes to the body when a focused node leaves the document: a
// keyboard user lands past the rail at the end of the page and has to tab back
// through every filter. Each of the five is exercised here, because the bug is
// per control and a shared helper covers nothing it is not called from.

import test from "node:test";
import assert from "node:assert/strict";

import { fire, mountApp, until, settle } from "./dom.js";
import { stubFetch } from "./helpers.js";
import { RATING_COURSES, RATINGS, SEATS_INDEX, SEATS_TERMS, entry, onlineMeeting, person, section, taught, HEADSHOTS } from "./fixtures.js";

const TERM = "1268";
const PAGE = "https://aireethebot.github.io/ProfScout/";
const MWF = ["monday", "wednesday", "friday"];

// 1002 is online, so "Hide online sections" is what removes it and brings up
// both notes. CSE 2231 is demoted to related, which is what the calendar's own
// note is about.
const COURSES = [
  entry("CSE", "2221", "Software 1", [
    taught(1001, MWF, "9:00 AM", "9:55 AM", ["Stephen Gomori"]),
    section(1002, { meetings: [onlineMeeting(["tuesday"], "1:00 PM", "1:55 PM", [person("Timothy Long")])] }),
  ]),
  entry("CSE", "2231", "Software 2", [
    taught(2001, MWF, "11:10 AM", "12:05 PM", ["Stephen Gomori"]),
  ]),
];

const TERMS = { data: { data: [{ strm: TERM, descr: "Autumn 2026", startDate: "2026-08-25", endDate: "2026-12-16" }] } };

function serve() {
  return stubFetch(new Map([
    ["data/ratings.json", RATINGS],
    ["data/ratings-courses.json", RATING_COURSES],
    ["data/headshots.json", HEADSHOTS],
    ["data/seats.json", SEATS_INDEX],
    [`data/seats-${TERM}.json`, SEATS_TERMS[TERM]],
    [`data/trend-${TERM}.json`, { ok: false, status: 404, json: async () => null }],
    [/searchableTermsV2/, TERMS],
    [/\/classes\/search/, { data: { totalItems: 2, totalPages: 1, courses: COURSES } }],
  ]));
}

// The id of whatever holds focus, so a failure names the node instead of
// printing the whole element.
const focus = (page) => page.document.activeElement.id || page.document.activeElement.tagName;

/** A page that has run its search and painted. */
async function searched(url, { rows = 2 } = {}) {
  const page = await mountApp({ query: "CSE 2221", term: TERM, url });
  await until(() => page.all(".section").length >= rows, "the search to paint");
  await settle(2); // openLinked runs inside that same paint
  return page;
}

test("the clear button hands focus on before it hides itself", async (t) => {
  t.after(serve());
  const page = await searched(`${PAGE}?hideOnline=1`, { rows: 1 });
  assert.equal(page.el("#f-clear").hidden, false);

  page.el("#f-clear").click();

  assert.equal(page.el("#f-clear").hidden, true, "the button is still on screen, so nothing was lost");
  assert.equal(focus(page), "results");
});

test("the filters note's button hands focus on before the repaint deletes it", async (t) => {
  t.after(serve());
  const page = await searched(`${PAGE}?hideOnline=1`, { rows: 1 });

  const button = page.el(".hidden-note button");
  assert.equal(button.textContent, "Show them anyway");
  button.click();

  assert.equal(page.all(".section").length, 2, "the hidden section did not come back");
  assert.equal(focus(page), "results");
});

test("the calendar's related-courses button hands focus on", async (t) => {
  t.after(serve());
  const page = await searched(PAGE);

  page.el("#view-cal").click();
  const button = page.el(".hidden-note button");
  assert.equal(button.textContent, "See them in list view");
  button.click();

  assert.equal(page.el("#view-list").getAttribute("aria-pressed"), "true");
  assert.equal(focus(page), "results");
});

// The fifth control, and the one that shipped after an earlier fix was written. It sits in
// a paragraph its own handler replaces, exactly like the other four.
test("regression #74: the shared link's offer hands focus on", async (t) => {
  t.after(serve());
  const page = await searched(`${PAGE}?class=1002&hideOnline=1`, { rows: 1 });

  const button = page.el(".link-note button");
  assert.equal(button.textContent, "Show it anyway");
  button.click();

  assert.equal(page.el(".section.is-selected")?.dataset.classNumber, "1002");
  assert.equal(focus(page), "results");
});

// Collapsed the results column is not on screen, so handing focus to it is the
// same loss by another route. The pane the link just opened takes it instead.
test("regression #74: collapsed, the offer leaves focus on the pane it opened", async (t) => {
  t.after(serve());
  const page = await searched(`${PAGE}?class=1002&hideOnline=1`, { rows: 1 });
  // The object app.js holds, so flipping it here is what a phone is.
  page.window.matchMedia("(max-width: 64rem)").matches = true;

  page.el(".link-note button").click();

  assert.equal(page.el(".app").dataset.view, "detail");
  assert.equal(focus(page), "detail");
});

test("a welcome example hands focus on before the welcome screen goes", async (t) => {
  t.after(serve());
  const page = await mountApp({ term: TERM, url: PAGE });
  await until(() => page.el("#welcome").hidden === false, "the welcome screen");

  page.el(".quick-courses button").click();
  await until(() => page.all(".section").length > 0, "the results");

  assert.equal(page.el("#welcome").hidden, true, "the button is still on screen, so nothing was lost");
  assert.equal(focus(page), "results");
});

test("saving with the keyboard keeps focus on the redrawn Save button", async (t) => {
  t.after(serve());
  const page = await mountApp({ query: "CSE 2221", term: TERM });
  await until(() => page.all(".section").length > 0, "the results");
  page.el(".section").click();
  await settle(5);
  const before = page.el("#detail-body .d-plan");
  before.focus();
  before.click();
  const after = page.el("#detail-body .d-plan");
  assert.notEqual(after, before, "the pane was redrawn");
  assert.equal(page.document.activeElement, after);
});

test("the hide full box is off the schedule however the page got there", async (t) => {
  t.after(serve());
  const page = await mountApp({ url: `${PAGE}?plan=1001&term=${TERM}` });
  await until(() => page.el(".plan-item"), "the shared schedule");
  assert.equal(page.el(".quick-full").hidden, true);
  page.el("#view-list").click();
  assert.equal(page.el(".quick-full").hidden, false);
});

test("clearing the filters shuts the panel that focus is leaving", async (t) => {
  t.after(serve());
  const page = await searched(`${PAGE}?hideOnline=1`, { rows: 1 });
  page.el("#rail-toggle").click();
  assert.equal(page.el(".app").dataset.rail, "open");
  page.el("#f-clear").click();
  assert.equal(page.el(".app").dataset.rail, "closed");
  assert.equal(focus(page), "results");
});

/** A page with class 1001 saved and the Schedule tab open. */
async function scheduled(t) {
  t.after(serve());
  const before = globalThis.localStorage;
  t.after(() => { globalThis.localStorage = before; });
  const values = new Map();
  globalThis.localStorage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const page = await searched();
  page.el('.section[data-class-number="1001"]').click();
  page.el("#detail-body .d-plan").click();
  page.el("#view-schedule").click();
  await until(() => /does not list/.test(page.el("#status").textContent), "the refresh");
  return page;
}

test("a save in another tab leaves the open class, and focus on its Save button, alone", async (t) => {
  const page = await scheduled(t);
  page.el('.plan-open[data-class-number="1001"]').click();
  page.el("#detail-body .d-plan").focus();
  const [item] = JSON.parse(globalThis.localStorage.getItem("finder.schedule.v1")).items;
  const other = JSON.parse(JSON.stringify(item).replaceAll("1001", "1002"));
  globalThis.localStorage.setItem("finder.schedule.v1", JSON.stringify({ version: 1, items: [item, other] }));
  fire(page.window, "storage", { key: "finder.schedule.v1" });
  assert.equal(page.all(".plan-item").length, 2);
  assert.equal(page.document.activeElement, page.el("#detail-body .d-plan"));

  // The open class is the one the other tab took off.
  globalThis.localStorage.setItem("finder.schedule.v1", JSON.stringify({ version: 1, items: [other] }));
  fire(page.window, "storage", { key: "finder.schedule.v1" });
  assert.equal(page.el("#detail-body .d-plan"), null);
  assert.equal(focus(page), "results");
});

test("the week grid keeps focus when the schedule is drawn again", async (t) => {
  const page = await scheduled(t);
  page.el("#view-schedule").click();
  page.el(".cal-scroll").focus();
  await until(() => /does not list/.test(page.el("#status").textContent), "the refresh");
  assert.equal(page.document.activeElement, page.el(".cal-scroll"));
});

test("the planner's way back to the schedule hands focus on", async (t) => {
  const page = await scheduled(t);
  page.el("#view-plan").click();
  page.el(".gen-head .plan-action").click();
  assert.ok(page.el(".plan-item"));
  assert.equal(focus(page), "results");
});

test("Back from an open section returns to its row", async (t) => {
  t.after(serve());
  const page = await searched();
  page.el('.section[data-class-number="2001"], .section[data-class-number="1001"]').click();
  page.el("#detail").focus();
  page.window.history.back();
  assert.equal(page.el("#detail-body .d-plan"), null);
  const row = page.el('.section[data-class-number="1001"]');
  assert.ok([row, row.querySelector(".section-open")].includes(page.document.activeElement));
});
