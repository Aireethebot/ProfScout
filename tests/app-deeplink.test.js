// Tested through the page. tests/deeplink.test.js pins the pure rules; this is what
// a student following a shared link actually gets: the section opens, a section
// the filters hid is offered back, and Back closes the pane.
//
// Nothing else in the suite loads js/render.js's related-courses branch or the
// popstate listener, so both are only measured here.

import test from "node:test";
import assert from "node:assert/strict";

import { fire, mountApp, until, settle } from "./dom.js";
import { stubFetch } from "./helpers.js";
import { GRADES, RATING_COURSES, RATINGS, SEATS_INDEX, SEATS_TERMS, entry, onlineMeeting, person, section, taught, HEADSHOTS } from "./fixtures.js";

const TERM = "1268";
const PAGE = "https://aireethebot.github.io/ProfScout/";
const MWF = ["monday", "wednesday", "friday"];

// 1002 is online, so "Hide online sections" is the filter that removes it.
// 2001 belongs to a course the search demotes to related, which is the only way
// to reach a row inside the folded <details>.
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

const selected = (page) => page.el(".section.is-selected");
const linkNote = (page) => page.el(".link-note");

/** A page that has followed a shared link and finished its search. */
async function followed(url, { rows = 2 } = {}) {
  const page = await mountApp({ query: "CSE 2221", term: TERM, url });
  await until(() => page.all(".section").length >= rows, "the search to paint");
  await settle(2); // openLinked runs inside the same paint, so nothing else to wait on
  return page;
}

test("a shared link opens the section it names", async () => {
  const restore = serve();
  const page = await followed(`${PAGE}?class=1002`);

  assert.equal(selected(page)?.dataset.classNumber, "1002", "the link did not select its section");
  assert.match(page.el("#detail-body").textContent, /Section 1002/);
  assert.equal(linkNote(page), null, "the link landed and still explained itself");
  assert.match(page.location.search, /class=1002/, "the open pane stopped naming its section");
  restore();
});

// The related list is built on first open, so a link into it has to force the
// build rather than only setting `open`. Taking integration's side of that hunk
// in js/render.js leaves openRelated destructured and unused, and the link falls
// through to "not in these results" with the row on the page all along.
test("a shared link into a related course opens the folded list", async () => {
  const restore = serve();
  const page = await followed(`${PAGE}?class=2001`);

  assert.equal(page.el("details.related")?.open, true, "the related list stayed folded");
  assert.equal(selected(page)?.dataset.classNumber, "2001", "the row inside it was never built");
  assert.doesNotMatch(page.el("#status").textContent, /not in these results/);
  restore();
});

test("a section the filters hid is offered back, and the offer clears the filters", async () => {
  const restore = serve();
  const page = await followed(`${PAGE}?class=1002&hideOnline=1`, { rows: 1 });

  assert.equal(page.el("#f-online").checked, true);
  assert.equal(selected(page), null, "a hidden section was selected anyway");
  assert.match(linkNote(page).textContent, /^Section 1002 is hidden by your filters\./);
  assert.match(page.el("#status").textContent, /Section 1002 is hidden by your filters\./);

  linkNote(page).querySelector("button").click();

  assert.equal(page.el("#f-online").checked, false, "the offer overrode the filter instead of clearing it");
  assert.equal(selected(page)?.dataset.classNumber, "1002");
  assert.equal(page.el("#f-clear").hidden, true, "the rail still claims a filter is on");
  restore();
});

// Regression. The popstate handler used to reset the deleted
// `showHidden`, which is a ReferenceError under module strict mode: Back threw
// before it closed anything, and looked dead.
test("regression #64: browser Back closes the pane rather than throwing", async () => {
  const restore = serve();
  const page = await followed(`${PAGE}`);

  page.el('[data-class-number="1001"]').click();
  assert.equal(selected(page)?.dataset.classNumber, "1001");
  assert.match(page.location.search, /class=1001/);

  page.history.back();

  assert.equal(selected(page), null, "Back left the section selected");
  assert.equal(page.el("#detail-body").textContent.includes("Section 1001"), false, "Back left the pane open");
  assert.doesNotMatch(page.location.search, /class=/);
  restore();
});

// node:test ships a navigator with no clipboard, so js/detail.js draws no copy
// button at all and a suite that never defines one measures nothing.
test("the class number is copyable where the browser has a clipboard", async (t) => {
  const copied = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { clipboard: { writeText: async (text) => { copied.push(text); } } },
  });
  t.after(() => Object.defineProperty(globalThis, "navigator", original));

  const restore = serve();
  const page = await followed(`${PAGE}?class=1001`);

  const copy = page.el(".d-act");
  assert.equal(copy?.getAttribute("aria-label"), "Copy class number");
  copy.click();
  await until(() => copied.length === 1, "the class number to reach the clipboard");
  assert.deepEqual(copied, ["1001"]);
  restore();
});

/** A share sheet, which node:test's navigator has no more than it has a clipboard. */
function stubShare(t, share) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { share } });
  t.after(() => Object.defineProperty(globalThis, "navigator", original));
}

test("the detail keeps the URL link without a share-sheet action", async (t) => {
  const shared = [];
  stubShare(t, async (data) => { shared.push(data); });
  t.after(serve());

  const page = await followed(`${PAGE}?class=1001`);
  assert.equal(page.all(".d-act").some((node) => node.textContent === "Share"), false);
  assert.equal(shared.length, 0);
  assert.match(page.location.search, /class=1001/);
});

// Closing the sheet without sending rejects, and an unhandled rejection is a
// crash on the page rather than a student changing their mind.
test("a browser share API is never invoked by saving a section", async (t) => {
  let tried = 0;
  stubShare(t, async () => { tried += 1; throw new Error("AbortError"); });
  t.after(serve());

  const page = await followed(`${PAGE}?class=1001`);
  page.el(".d-act").click();
  await settle(2);
  assert.equal(tried, 0);
  assert.equal(page.el(".section.is-selected")?.dataset.classNumber, "1001");
});

// A link that missed leaves a note on the results, and the next row opened is
// the answer to it. Nothing else in the suite opens a second section, so the
// whole of deselectRows is only measured here.
test("regression #64: opening a section clears the last one and the note that missed it", async (t) => {
  t.after(serve());
  const page = await followed(`${PAGE}?class=9999`);

  assert.match(linkNote(page).textContent, /^Section 9999 is not in these results\./);
  assert.equal(selected(page), null);

  page.el('[data-class-number="1001"]').click();
  assert.equal(selected(page)?.dataset.classNumber, "1001");
  assert.equal(linkNote(page), null, "the note still names a section the pane is no longer about");

  page.el('[data-class-number="1002"]').click();

  assert.deepEqual(page.all(".section.is-selected").map((row) => row.dataset.classNumber), ["1002"]);
  assert.deepEqual(page.all("[aria-current]").map((row) => row.dataset.classNumber), ["1002"],
    "two rows are announced as current at once");
  assert.match(page.location.search, /class=1002/);
});

// The pane's own Back button, which nothing else in the suite presses. Three
// things have to happen at once: the link stops naming a section, the row it
// named keeps its selection, and focus goes back to that row rather than to the
// pane that is no longer on screen.
test("regression #64: the pane's Back button closes it, unnames the section and returns focus to its row", async (t) => {
  t.after(serve());
  const page = await followed(PAGE);
  // The object app.js holds, so flipping it here is what a phone is.
  page.window.matchMedia("(max-width: 64rem)").matches = true;

  page.el('[data-class-number="1001"]').click();
  assert.equal(page.el(".app").dataset.view, "detail");
  assert.match(page.location.search, /class=1001/);

  page.el("#detail-back").click();

  assert.equal(page.el(".app").dataset.view, "results");
  assert.doesNotMatch(page.location.search, /class=/, "a shut pane still names its section");
  assert.equal(selected(page)?.dataset.classNumber, "1001", "the row lost the selection focus was about to go back to");
  assert.equal(page.document.activeElement.closest(".section")?.dataset.classNumber, "1001");
});

// An entry is the whole URL, so Back has to put the rail back too. Only the
// pane pushes, so the entry behind it is the search as it was before the pane
// opened, filters and all.
test("regression #64: Back undoes a filter set after the pane opened", async (t) => {
  t.after(serve());
  const page = await followed(PAGE);

  page.el('[data-class-number="1001"]').click();
  page.el("#f-online").checked = true;
  fire(page.el("#filters"), "change");
  assert.equal(page.all(".section").length, 1);
  // 1001 survives the filter, so it stays open and the link keeps naming it.
  assert.equal(selected(page)?.dataset.classNumber, "1001");
  assert.match(page.location.search, /class=1001/);

  page.history.back();

  assert.equal(page.el("#f-online").checked, false, "the rail kept a filter the URL no longer carries");
  assert.equal(page.all(".section").length, 2);
  assert.equal(page.el("#f-clear").hidden, true);
  assert.doesNotMatch(page.location.search, /hideOnline/);
});

// A link's section belongs to the search it arrived with. Landing on one that
// names a section but no query leaves it pending over the welcome screen, and
// without the guard the next search a student types inherits it and is told
// about a section they never asked for.
test("regression #64: a link's section does not follow a search the student typed", async (t) => {
  t.after(serve());
  const page = await mountApp({ term: TERM, url: `${PAGE}?class=9999` });
  await until(() => page.el("#welcome").hidden === false, "the welcome screen");

  page.el("#q").value = "CSE 2221";
  page.el("#go").click();
  await until(() => page.all(".section").length === 2, "the typed search to paint");

  assert.equal(linkNote(page), null, "the new search was annotated with the old link's section");
  assert.doesNotMatch(page.location.search, /class=/);
});

// <details> hides its content rather than deferring it, so the related courses
// are built on first open. A link into one opens the list itself and builds it,
// and the browser answers that `open` with a toggle event, so the same open
// arrives twice and the build has to survive being asked again.
test("regression #64: the related list builds on first unfold and only once", async (t) => {
  t.after(serve());
  const page = await followed(PAGE);

  const details = page.el("details.related");
  assert.ok(!details.open);
  assert.equal(page.el('[data-class-number="2001"]'), null, "the folded list was built before anyone asked");

  details.open = true;
  fire(details, "toggle");
  assert.equal(page.all('[data-class-number="2001"]').length, 1, "unfolding the list built nothing");

  fire(details, "toggle");
  assert.equal(page.all('[data-class-number="2001"]').length, 1, "the list built a second copy of itself");
});

test("grades for related courses fill in without redrawing the page", async (t) => {
  const math = entry("MATH", "1151", "Calculus 1", [
    taught(3001, MWF, "9:00 AM", "9:55 AM", ["Ada Teacher"]), taught(3002, MWF, "1:00 PM", "1:55 PM", ["Paolo Bucci"]),
  ]);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  t.after(serve());
  const served = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) === "data/grades.json") return { ok: true, status: 200, json: async () => ({ released: "2026", subjects: { MATH: "grades/MATH.json" }, instructors: { "bucci.2": { name: "Paolo Bucci", terms: 9, courses: {} } } }) };
    if (String(url) === "data/grades/MATH.json") { await held; return { ok: true, status: 200, json: async () => ({ subject: "MATH", instructors: { "bucci.2": { "MATH 1151": GRADES.instructors["bucci.2"].courses["CSE 2221"] } } }) }; }
    if (/classes.search/.test(String(url))) return { ok: true, status: 200, json: async () => ({ data: { totalItems: 2, totalPages: 1, courses: [COURSES[0], math] } }) };
    return served(url, init);
  };
  const page = await followed(PAGE, { rows: 2 });
  const primary = page.el("#results .course");
  const details = page.el("details.related");
  details.open = true;
  fire(details, "toggle");
  const card = details.querySelector(".course");
  assert.equal(card.querySelector(".teacher-gpa"), null);
  card.querySelector(".course-compare").click();
  const rating = card.querySelectorAll(".compare-sort")[1];
  rating.click();
  const label = rating.textContent;
  const name = card.querySelectorAll(".compare-name")[1];
  const who = name.textContent;
  name.focus();
  card.querySelector(".compare-scroll").scrollLeft = 115;
  release();
  await until(() => card.querySelector(".teacher-gpa"), "the GPA");
  assert.equal(page.el("#results .course"), primary, "the list was not redrawn");
  assert.equal(card.querySelector(".course-compare").getAttribute("aria-expanded"), "true");
  assert.equal(card.querySelectorAll(".compare").length, 1);
  assert.equal(page.document.activeElement.textContent, who, "focus stays on the same professor");
  assert.equal(card.querySelector(".compare-scroll").scrollLeft, 115);
  assert.equal(card.querySelector("th[aria-sort]")?.textContent, label);
});

test("Compare opened after grades arrive follows the GPA order", async (t) => {
  const math = entry("MATH", "1151", "Calculus 1", [
    taught(3001, MWF, "9:00 AM", "9:55 AM", ["Ada Teacher"]), taught(3002, MWF, "1:00 PM", "1:55 PM", ["Paolo Bucci"]),
    taught(3003, MWF, "2:00 PM", "2:55 PM", ["Aaron Able"]),
  ]);
  for (const sort of ["gpa", ""]) {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    t.after(serve());
    const served = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url) === "data/grades.json") return { ok: true, status: 200, json: async () => ({ released: "2026", subjects: { MATH: "grades/MATH.json" }, instructors: { "bucci.2": { name: "Paolo Bucci", terms: 9, courses: {} } } }) };
      if (String(url) === "data/grades/MATH.json") { await held; return { ok: true, status: 200, json: async () => ({ subject: "MATH", instructors: { "bucci.2": { "MATH 1151": GRADES.instructors["bucci.2"].courses["CSE 2221"] } } }) }; }
      if (/classes.search/.test(String(url))) return { ok: true, status: 200, json: async () => ({ data: { totalItems: 2, totalPages: 1, courses: [COURSES[0], math] } }) };
      return served(url, init);
    };
    const page = await followed(`${PAGE}?sort=${sort}`, { rows: 2 });
    const details = page.el("details.related");
    details.open = true;
    fire(details, "toggle");
    const card = details.querySelector(".course");
    release();
    await until(() => card.querySelector(".teacher-gpa"), "the GPA");
    card.querySelector(".course-compare").click();
    const names = card.querySelectorAll(".compare-name").map((node) => node.textContent);
    assert.deepEqual(names, sort ? ["Paolo Bucci", "Aaron Able", "Ada Teacher"] : ["Aaron Able", "Paolo Bucci", "Ada Teacher"]);
  }
});

test("a section link for a term that is gone does not open another class", async (t) => {
  t.after(serve());
  const page = await mountApp({ url: `${PAGE}?term=1262&q=CSE+2221&class=1001` });
  await until(() => linkNote(page), "the note");
  assert.match(linkNote(page).textContent, /in a term that is not available right now, so it was not opened\. This is Autumn 2026\./);
  assert.equal(selected(page), null);
  assert.match(page.location.search, /term=1268/);
});
