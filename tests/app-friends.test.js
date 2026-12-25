// The Friends panel on the real page. The rules themselves are in
// friends.test.js; this is that it never touches the student's own schedule,
// survives redraws, and copes with a second tab, full storage and no answer.

import test from "node:test";
import assert from "node:assert/strict";

import { mountApp, fire, settle, until } from "./dom.js";
import { stubFetch } from "./helpers.js";
import { HEADSHOTS, RATING_COURSES, RATINGS, SEATS_INDEX, SEATS_TERMS, entry, taught } from "./fixtures.js";

const TERM = "1268";
const COURSES = [entry("CSE", "2221", "Software 1", [
  taught(1001, ["monday", "wednesday", "friday"], "9:00 AM", "9:55 AM", ["Paolo Bucci"]),
  taught(1011, ["tuesday", "thursday"], "10:20 AM", "11:15 AM", ["Paolo Bucci"], { component: "Recitation" }),
  taught(1012, ["tuesday", "thursday"], "11:30 AM", "12:25 PM", ["Paolo Bucci"], { component: "Recitation" }),
  taught(1013, ["tuesday", "thursday"], "12:40 PM", "1:35 PM", ["Paolo Bucci"], { component: "Laboratory" }),
])];

function serve(queries = [], gate = null) {
  return stubFetch([
    [/searchableTermsV2/, { data: { data: [{ strm: TERM, descr: "Autumn 2026" }] } }],
    [/\/classes\/search/, (raw) => {
      const q = new URL(raw).searchParams.get("q");
      queries.push(q);
      // Reproduce the live API behavior that exposed the regression: a lookup
      // by class number can return that section without its linked partner.
      const numeric = /^\d+$/.test(q ?? "");
      const courses = numeric
        ? COURSES.map((found) => ({ ...found, sections: found.sections.filter((section) => String(section.classNumber) === q) }))
          .filter((found) => found.sections.length)
        : COURSES;
      const body = { data: { totalItems: courses.length, totalPages: 1, courses } };
      // A held gate keeps the schedule refresh's class-number lookups in flight.
      // "CSE 2221" goes out as q=2221 with a subject, so a bare number is the tell.
      const lookup = numeric && !new URL(raw).searchParams.get("subject");
      return lookup && gate ? gate.wait.then(() => body) : body;
    }],
    ["data/ratings.json", RATINGS],
    ["data/ratings-courses.json", RATING_COURSES],
    ["data/headshots.json", HEADSHOTS],
    ["data/seats.json", SEATS_INDEX],
    [`data/seats-${TERM}.json`, SEATS_TERMS[TERM]],
    [`data/trend-${TERM}.json`, { ok: false, status: 404, json: async () => null }],
  ]);
}

function gated() {
  let open;
  return { wait: new Promise((resolve) => { open = resolve; }), open: () => open() };
}

function memoryStorage() {
  const values = new Map();
  return { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) };
}

const OWN = "finder.schedule.v1";
const KEY = "profscout.friends.v1";
const HOME = "https://aireethebot.github.io/ProfScout/";
const link = (plan, term = TERM) => `${HOME}?term=${term}&plan=${plan}&view=schedule`;

/** The Schedule tab with section 1011 saved, and hands to work the panel with. */
async function schedulePage(t, { gate = null, queries = [], save = true } = {}) {
  t.after(serve(queries, gate));
  const before = globalThis.localStorage;
  const store = memoryStorage();
  const storage = { full: false, getItem: store.getItem, setItem: (key, value) => { if (storage.full) throw new Error("QuotaExceededError"); store.setItem(key, value); } };
  globalThis.localStorage = storage;
  t.after(() => { globalThis.localStorage = before; });
  const page = await mountApp({ query: "CSE 2221", term: TERM });
  await until(() => page.el('.section[data-class-number="1011"]'), "the section rows");
  if (save) {
    page.el('.section[data-class-number="1011"]').click();
    page.el("#detail-body .d-plan").click();
  }
  page.el("#view-schedule").click();
  await until(() => page.el(".friends"), "the panel");
  const box = (name) => page.el(`.fr-form input[name="friend-${name}"]`);
  const type = (name, address) => { box("name").value = name; box("link").value = address; };
  const said = () => page.el(".fr-status").textContent;
  const add = async (name, address) => {
    if (page.el(".fr-form").hidden) page.el(".fr-add").click();
    type(name, address);
    fire(page.el(".fr-form"), "submit");
    await until(() => said() && !/^Looking/.test(said()), "an answer");
  };
  const chips = () => page.all("button.fr-name").map((chip) => chip.textContent.slice(1));
  return { page, storage, box, type, said, add, chips, own: () => storage.getItem(OWN) };
}

test("adding a friend shows the week together and leaves your schedule alone", async (t) => {
  const { page, add, said, chips, own, box } = await schedulePage(t);
  await settle();
  const before = own();
  assert.equal(page.el(".plan-week").hidden, false, "the usual calendar until there is a friend");
  await add("Maya", link("1012"));
  assert.equal(said(), "Added Maya.");
  assert.deepEqual(chips(), ["Maya"]);
  assert.equal(page.el(".fr-count").textContent, "1 of 4 added");
  assert.equal(page.el(".plan-week").hidden, true);
  assert.match(page.el(".fr-how").textContent, /^Maya is in your lecture$/, "1011 and 1012 share lecture 1001");
  assert.equal(page.el(".fr-form").hidden, true);
  assert.equal(box("link").value, "");
  assert.equal(own(), before);
  assert.equal(page.el("#schedule-count").textContent, "1");
  assert.equal(page.all(".plan-item").length, 1);
  assert.doesNotMatch(page.location.search, /1012/, "a friend is not in your own link");
  // Yours open as usual, theirs do not.
  const mine = page.all("button.fr-block").map((block) => block.dataset.classNumber);
  assert.ok(mine.includes("1011") && mine.includes("1001") && !mine.includes("1012"));
  page.el('button.fr-block[data-class-number="1011"]').click();
  assert.ok(page.el("#detail-body .d-plan"));
});

test("friends are still there after a reload, and removing the last brings the usual calendar back", async (t) => {
  const { add } = await schedulePage(t);
  await add("Maya", link("1011"));
  const page = await mountApp({ url: `${HOME}?term=${TERM}&view=schedule` });
  await until(() => page.el("button.fr-name"), "the saved friend");
  assert.match(page.el(".fr-how").textContent, /in your section/);
  page.el(".fr-remove").click();
  assert.equal(page.all("button.fr-name").length, 0);
  assert.equal(page.el(".plan-week").hidden, false);
  assert.equal(page.el(".fr-week"), null);
  assert.deepEqual(JSON.parse(globalThis.localStorage.getItem(KEY)).friends, []);
});

test("a redraw of the schedule keeps what is being typed", async (t) => {
  const gate = gated();
  const { page, box, type } = await schedulePage(t, { gate });
  page.el(".fr-add").click();
  type("May", "https://aire");
  box("link").focus();
  const node = page.el(".friends");
  gate.open();
  await until(() => /refreshed|linked/.test(page.el("#status").textContent), "the refresh to redraw");
  assert.equal(page.el(".friends"), node);
  assert.equal(box("name").value, "May");
  assert.equal(box("link").value, "https://aire");
  assert.equal(page.el(".fr-form").hidden, false);
  assert.equal(page.document.activeElement, box("link"));
});

test("a link that cannot be used says why, and keeps what was typed", async (t) => {
  const { add, said, chips, box } = await schedulePage(t);
  await add("", link("1012"));
  assert.match(said(), /Type a name/);
  await add("Maya", "https://example.com/");
  assert.match(said(), /not a shared schedule/);
  await add("Maya", link("1012", "1262"));
  assert.match(said(), /That link is for .*Switch to that term/);
  await add("Maya", link("9999"));
  assert.match(said(), /None of the classes/);
  assert.equal(box("name").value, "Maya");
  assert.deepEqual(chips(), []);
});

test("no answer from Ohio State adds nobody", async (t) => {
  const { add, said, chips, storage } = await schedulePage(t);
  await settle();
  const served = globalThis.fetch;
  globalThis.fetch = async (url, init) => (/classes.search/.test(String(url)) ? { ok: false, status: 503, json: async () => null } : served(url, init));
  await add("Maya", link("1012"));
  assert.match(said(), /did not answer/);
  assert.deepEqual(chips(), []);
  assert.equal(storage.getItem(KEY), undefined);
});

test("four friends at most, and the same name again takes the new link", async (t) => {
  const { page, add, said, chips } = await schedulePage(t);
  for (const name of ["Ana", "Ben", "Cy", "Dee"]) await add(name, link("1012"));
  await add("Eve", link("1012"));
  assert.match(said(), /up to 4 friends/);
  await add("ben", link("1011"));
  assert.equal(said(), "Updated ben.");
  assert.deepEqual(chips(), ["Ana", "ben", "Cy", "Dee"]);
  assert.match(page.el(".fr-how").textContent, /^ben is in your section\. Ana, Cy and Dee are in your lecture$/);
  const colors = JSON.parse(globalThis.localStorage.getItem(KEY)).friends.map((friend) => friend.color);
  assert.deepEqual([...colors].sort(), [1, 2, 3, 4]);
});

test("hiding a friend takes them off the week and keeps them", async (t) => {
  const { page, add } = await schedulePage(t);
  await add("Maya", link("1012"));
  const blocks = page.all(".fr-block").length;
  page.el("button.fr-name").click();
  assert.equal(page.el("button.fr-name").getAttribute("aria-pressed"), "false");
  assert.ok(page.all(".fr-block").length < blocks);
  assert.equal(page.el(".fr-how"), null);
  page.el("button.fr-name").click();
  assert.equal(page.all(".fr-block").length, blocks);
});

test("two tabs keep each other's friends", async (t) => {
  const { page, add, chips, storage } = await schedulePage(t);
  await add("Maya", link("1012"));
  const saved = JSON.parse(storage.getItem(KEY));
  const other = { ...saved.friends[0], name: "Jordan", color: 2 };
  storage.setItem(KEY, JSON.stringify({ version: 1, friends: [...saved.friends, other] }));
  // Before the event arrives, this tab adds one of its own.
  await add("Sam", link("1011"));
  assert.deepEqual(chips(), ["Maya", "Jordan", "Sam"]);
  storage.setItem(KEY, JSON.stringify({ version: 1, friends: [other] }));
  fire(page.window, "storage", { key: KEY });
  assert.deepEqual(chips(), ["Jordan"]);
});

test("full storage says so and still works for this visit", async (t) => {
  const { add, said, chips, storage, own } = await schedulePage(t);
  await settle();
  const before = own();
  storage.full = true;
  await add("Maya", link("1012"));
  assert.match(said(), /Added Maya\. This browser could not store it/);
  await add("Jordan", link("1011"));
  assert.deepEqual(chips(), ["Maya", "Jordan"]);
  storage.full = false;
  await add("Sam", link("1013"));
  assert.equal(said(), "Added Sam.");
  assert.equal(JSON.parse(storage.getItem(KEY)).friends.length, 3);
  assert.equal(own(), before);
});

test("broken saved friends are ignored", async (t) => {
  const { storage, add } = await schedulePage(t);
  await add("Maya", link("1012"));
  const good = JSON.parse(storage.getItem(KEY)).friends[0];
  storage.setItem(KEY, JSON.stringify({ version: 1, friends: [null, { name: "x" }, { ...good, classes: [{}] }, { ...good, unpicked: "abc" },
    ...[[null], "x"].map((meetings) => ({ ...good, classes: [{ ...good.classes[0], section: { ...good.classes[0].section, meetings } }] })), good] }));
  const page = await mountApp({ url: `${HOME}?term=${TERM}&view=schedule` });
  await until(() => page.el("button.fr-name"), "the good one");
  assert.equal(page.all("button.fr-name").length, 1);
});

test("a day-old friend is looked up again once, and kept when that fails", async (t) => {
  const { storage, add } = await schedulePage(t);
  await add("Maya", link("1012"));
  const saved = JSON.parse(storage.getItem(KEY));
  saved.friends[0].checked = 1;
  storage.setItem(KEY, JSON.stringify(saved));
  const served = globalThis.fetch;
  globalThis.fetch = async (url, init) => (/classes.search/.test(String(url)) ? { ok: false, status: 503, json: async () => null } : served(url, init));
  const down = await mountApp({ url: `${HOME}?term=${TERM}&view=schedule` });
  await until(() => down.el("button.fr-name"), "the friend");
  await settle();
  assert.equal(JSON.parse(storage.getItem(KEY)).friends[0].checked, 1);
  assert.equal(JSON.parse(storage.getItem(KEY)).friends[0].classes.length, 2);
  globalThis.fetch = served;
  await mountApp({ url: `${HOME}?term=${TERM}&view=schedule` });
  await until(() => JSON.parse(storage.getItem(KEY)).friends[0].checked > 1, "the new check");
});

test("friends work before anything of your own is saved", async (t) => {
  const { page, add } = await schedulePage(t, { save: false });
  await add("Maya", link("1012"));
  assert.ok(page.el(".fr-week"));
  assert.match(page.el(".fr-cards .fr-none").textContent, /Save your own classes/);
});

test("a friend's lecture without a recitation is said, not counted as free", async (t) => {
  const { page, add } = await schedulePage(t);
  await add("Maya", link("1001"));
  assert.ok(page.all(".fr-note").some((note) => /Maya has not picked a lab or recitation for CSE 2221/.test(note.textContent)));
});

/** Your saved recitation without the lecture it brings, as a failed seat file leaves it. */
function loseLecture(storage) {
  const saved = JSON.parse(storage.getItem(OWN));
  for (const item of saved.items) item.included = [];
  storage.setItem(OWN, JSON.stringify(saved));
  return storage.getItem(OWN);
}
const mondayFree = (page) => page.all(".fr-cards .fr-card")[1].querySelector("li span")?.textContent;

test("a lecture missing from your saved schedule is never called free time", async (t) => {
  const { storage, add } = await schedulePage(t);
  await add("Maya", link("1011"));
  const before = loseLecture(storage);
  const page = await mountApp({ url: `${HOME}?term=${TERM}&view=schedule` });
  await until(() => page.el("button.fr-name"), "the friend");
  assert.doesNotMatch(mondayFree(page) ?? "", /^9a/, "nothing is claimed while it is checked");
  await until(() => mondayFree(page), "the check");
  page.el("button.fr-name").click();
  assert.equal(mondayFree(page), "9:55a to 8p");
  page.el("button.fr-name").click();
  assert.match(page.el(".fr-how").textContent, /in your section/);
  assert.equal(storage.getItem(OWN), before);
});

test("links that cannot be checked are said, and nobody is added without them", async (t) => {
  const { storage, add } = await schedulePage(t);
  await add("Maya", link("1011"));
  loseLecture(storage);
  const served = globalThis.fetch;
  globalThis.fetch = async (url, init) => (/seats/.test(String(url)) ? { ok: false, status: 503, json: async () => null } : served(url, init));
  const page = await mountApp({ url: `${HOME}?term=${TERM}&view=schedule` });
  await until(() => /Not shown until your linked classes can be checked/.test(page.el(".fr-cards").textContent), "the reason");
  assert.equal(page.all(".fr-gap").length, 0);
  assert.equal(mondayFree(page), undefined);
  page.el(".fr-add").click();
  page.el('.fr-form input[name="friend-name"]').value = "Jo";
  page.el('.fr-form input[name="friend-link"]').value = link("1012");
  fire(page.el(".fr-form"), "submit");
  await until(() => /did not answer/.test(page.el(".fr-status").textContent), "the refusal");
  assert.equal(page.all("button.fr-name").length, 1);
});

test("redrawing the week keeps the open class marked", async (t) => {
  const { page, add } = await schedulePage(t);
  await add("Maya", link("1012"));
  page.el('button.fr-block[data-class-number="1011"]').click();
  page.el("button.fr-name").click();
  const marked = page.all(".friends .is-selected");
  assert.deepEqual(marked.map((block) => [block.dataset.classNumber, block.getAttribute("aria-current")]), [["1011", "true"]]);
  page.el("#view-schedule").click();
  await until(() => /refreshed/.test(page.el("#status").textContent), "the refresh");
  assert.equal(page.all(".friends .is-selected").length, 0, "a new drawing of the tab closes the class");
});

test("the schedule refresh leaves focus where it was in the panel", async (t) => {
  const { page, add } = await schedulePage(t);
  await add("Maya", link("1012"));
  for (const selector of [".fr-toggle input", "button.fr-name", ".fr-remove", ".fr-add"]) {
    page.el("#view-schedule").click();
    page.el(selector).focus();
    await until(() => /refreshed/.test(page.el("#status").textContent), "the refresh");
    assert.equal(page.document.activeElement, page.el(selector), selector);
  }
});

test("an emoji name keeps its first character whole", async (t) => {
  const { page, add } = await schedulePage(t);
  await add("\u{1F600} Maya", link("1012"));
  assert.equal(page.el("button.fr-name .fr-dot").textContent, "\u{1F600}");
});

test("a friend's link from a term not in the menu names the term", async (t) => {
  const { add, said } = await schedulePage(t);
  await add("Maya", link("1012", "1274"));
  assert.match(said(), /That link is for Summer 2027\./);
});

test("a class whose lab nothing links is noted, for you and for a friend", async (t) => {
  t.after(() => { COURSES.length = 1; });
  // One course, two sections the seat file says nothing about.
  COURSES.push(entry("ECE", "2060", "Digital Logic", [
    taught(7001, ["monday"], "3:00 PM", "3:55 PM", ["Ada Teacher"]),
    taught(7002, ["friday"], "3:00 PM", "5:00 PM", ["Ada Teacher"], { component: "Laboratory" })]));
  const { page, add } = await schedulePage(t);
  await add("Maya", link("7001"));
  assert.match(page.all(".fr-note").map((note) => note.textContent).join(" "), /Maya may also need a lab, recitation or lecture for ECE 2060\./);
  await add("Ben", link("7001,7002"));
  assert.doesNotMatch(page.all(".fr-note").map((note) => note.textContent).join(" "), /Ben may/);
});

test("a day with three friends in different classes at once gets room for three", async (t) => {
  t.after(() => { COURSES.length = 1; });
  COURSES.push(...["MATH", "STAT", "ECON"].map((subject, i) => entry(subject, "1000", "Overlaps", [
    taught(2001 + i, ["monday"], "2:00 PM", "2:55 PM", ["Paolo Bucci"])])));
  const { page, add } = await schedulePage(t);
  await add("Maya", link("2001"));
  await add("Jordan", link("2002"));
  const room = () => page.all(".fr-week .cal-col").map((column) => column.style["--fr-split"]);
  assert.deepEqual(room(), ["2", "2", "2", "2", "2"]);
  await add("Sam", link("2003"));
  assert.deepEqual(room(), ["3", "2", "2", "2", "2"], "only the crowded day");
});
