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

test("a section can be saved, viewed, opened and removed", async (t) => {
  const queries = [];
  t.after(serve(queries));
  const before = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  t.after(() => { globalThis.localStorage = before; });

  const page = await mountApp({ query: "CSE 2221", term: TERM });
  await until(() => page.el('.section[data-class-number="1011"]'), "the section row");
  page.el('.section[data-class-number="1011"]').click();
  page.el("#detail-body .d-plan").click();

  assert.equal(page.el("#schedule-count").textContent, "1");
  assert.doesNotMatch(page.location.search, /plan=/, "a search's address is the search, so a reload opens it");
  assert.equal(page.el("#detail-body .d-plan").getAttribute("aria-pressed"), "true");
  assert.equal(page.el("#detail-body .d-plan").textContent, "Saved");

  page.el("#view-schedule").click();
  await until(() => page.el(".plan-item"), "the saved schedule");
  assert.match(page.location.search, /plan=1011/);
  await until(() => queries.includes("1001"), "the linked lecture refresh");
  await until(() => /linked sections refreshed/i.test(page.el("#status").textContent), "the completed schedule refresh");
  assert.match(page.el(".plan-item").textContent, /CSE 2221/);
  assert.match(page.el(".plan-item").textContent, /Includes section 1001/);
  assert.deepEqual(new Set(page.all(".plan .cal-item").map((node) => node.dataset.classNumber)),
    new Set(["1001", "1011"]), "the required lecture is on the calendar too");
  assert.match(page.el(".plan-ok").textContent, /No time conflicts/);

  page.el(".plan-open").click();
  assert.match(page.el("#detail-body").textContent, /Paolo Bucci/);

  page.el(".plan-remove").click();
  assert.equal(page.el("#schedule-count").textContent, "0");
  assert.equal(page.el(".plan-item"), null);
  assert.doesNotMatch(page.location.search, /plan=/);
});

test("a shared class-number plan is refreshed and opens in schedule view", async (t) => {
  t.after(serve());
  const before = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  t.after(() => { globalThis.localStorage = before; });

  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=1001` });
  await until(() => page.el(".plan-item"), "the shared schedule");

  assert.equal(page.el("#view-schedule").getAttribute("aria-pressed"), "true");
  assert.match(page.el(".plan-item").textContent, /CSE 2221/);
  assert.match(page.el("#status").textContent, /refreshed/i);
});

test("a shared plan that replaces saved sections offers them back", async (t) => {
  t.after(serve());
  const before = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  t.after(() => { globalThis.localStorage = before; });

  const mine = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&q=CSE+2221` });
  await until(() => mine.el('.section[data-class-number="1011"]'), "the section row");
  mine.el('.section[data-class-number="1011"]').click();
  mine.el("#detail-body .d-plan").click();
  assert.equal(mine.el("#schedule-count").textContent, "1");

  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=1012` });
  await until(() => page.el(".plan-restore"), "the restore bar");
  assert.match(page.el(".plan-restore").textContent, /replaced your 1 saved section/);
  page.el(".plan-restore button").click();
  await until(() => page.all(".plan-item").length === 2 || /1011/.test(page.location.search), "my section back");
  assert.match(page.location.search, /1011/);
  assert.equal(page.el(".plan-restore"), null);
});

test("submitting a course search from the schedule opens its list results", async (t) => {
  t.after(serve());
  const page = await mountApp();
  await until(() => page.el("#term").options.length > 0, "the term list");

  page.el("#view-schedule").click();
  assert.equal(page.el("#view-schedule").getAttribute("aria-pressed"), "true");

  page.el("#q").value = "CSE 2221";
  fire(page.el("#search"), "submit");
  await until(() => page.el('.section[data-class-number="1001"]'), "the searched course");

  assert.equal(page.el("#view-list").getAttribute("aria-pressed"), "true");
  assert.equal(page.el("#view-schedule").getAttribute("aria-pressed"), "false");
  assert.equal(page.el(".app").dataset.view, "results");
});

test("a section with several valid linked components asks instead of guessing", async (t) => {
  const queries = [];
  t.after(serve(queries));
  const before = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  t.after(() => { globalThis.localStorage = before; });

  const page = await mountApp({ query: "CSE 2221", term: TERM });
  await until(() => page.el('.section[data-class-number="1001"]'), "the lecture row");
  page.el('.section[data-class-number="1001"]').click();
  page.el("#detail-body .d-plan").click();
  page.el("#view-schedule").click();

  await until(() => page.all(".plan-choice-button").length === 3, "the linked-section choices");
  assert.deepEqual(page.all(".plan-choice-button").map((button) => button.textContent), [
    "Recitation 1011 · TuTh 10:20a–11:15a",
    "Recitation 1012 · TuTh 11:30a–12:25p",
    "Laboratory 1013 · TuTh 12:40p–1:35p",
  ]);

  page.all(".plan-choice-button")[1].click();
  assert.equal(page.el(".plan-needs"), null);
  assert.match(page.el(".plan-item").textContent, /Includes section 1012/);
  assert.deepEqual(new Set(page.all(".plan .cal-item").map((node) => node.dataset.classNumber)),
    new Set(["1001", "1012"]));
});

/** Save 1011 from a search, then open the schedule with its refresh held. */
async function savedWithRefreshHeld(t) {
  const gate = gated();
  const queries = [];
  t.after(serve(queries, gate));
  const before = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  t.after(() => { globalThis.localStorage = before; });

  const page = await mountApp({ query: "CSE 2221", term: TERM });
  await until(() => page.el('.section[data-class-number="1011"]'), "the section row");
  page.el('.section[data-class-number="1011"]').click();
  page.el("#detail-body .d-plan").click();
  page.el("#view-schedule").click();
  await until(() => queries.includes("1011"), "the refresh request");
  return { page, gate };
}

test("removing a section while the schedule refreshes keeps it removed", async (t) => {
  const { page, gate } = await savedWithRefreshHeld(t);
  page.el(".plan-remove").click();
  assert.equal(page.el("#schedule-count").textContent, "0");

  gate.open();
  await settle();
  assert.equal(page.el(".plan-item"), null, "the refresh drew the removed section back");
  assert.equal(page.el("#schedule-count").textContent, "0");
  assert.doesNotMatch(globalThis.localStorage.getItem("finder.schedule.v1") ?? "", /1011/,
    "the refresh saved the removed section again");
});

test("leaving the schedule while it refreshes does not pull the page back to it", async (t) => {
  const { page, gate } = await savedWithRefreshHeld(t);
  page.el("#view-list").click();
  await until(() => page.el('.section[data-class-number="1001"]'), "the list results");

  gate.open();
  await settle();
  assert.equal(page.el("#view-list").getAttribute("aria-pressed"), "true");
  assert.equal(page.el(".plan-item"), null, "the finished refresh replaced the list with the schedule");
  assert.ok(page.el('.section[data-class-number="1001"]'), "the list results are still on screen");
  assert.equal(page.el("#schedule-count").textContent, "1", "the saved section is kept");
});

/** A page with one section already saved in this browser. */
async function withSaved(t, number, serving = serve()) {
  t.after(serving);
  const before = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  t.after(() => { globalThis.localStorage = before; });
  const page = await mountApp({ query: "CSE 2221", term: TERM });
  await until(() => page.el(`.section[data-class-number="${number}"]`), "the section row");
  page.el(`.section[data-class-number="${number}"]`).click();
  page.el("#detail-body .d-plan").click();
  return page;
}

test("reloading a search with saved sections opens the search, not the schedule", async (t) => {
  const page = await withSaved(t, 1011);
  const again = await mountApp({ url: page.location.href });
  await until(() => again.el('.section[data-class-number="1001"]'), "the search again");
  assert.equal(again.el("#view-list").getAttribute("aria-pressed"), "true");
  assert.equal(again.el("#schedule-count").textContent, "1");
});

test("the offer to put replaced sections back survives a repaint and a reload", async (t) => {
  await withSaved(t, 1012);
  const url = `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=1011`;
  const page = await mountApp({ url });
  await until(() => page.el(".plan-restore"), "the restore bar");
  page.el("#view-schedule").click();
  await until(() => /refreshed/.test(page.el("#status").textContent), "the refresh");
  assert.ok(page.el(".plan-restore"), "one repaint threw the offer away");
  const again = await mountApp({ url: page.location.href });
  await until(() => again.el(".plan-restore"), "the offer after a reload");
  again.all(".plan-restore button")[1].click();
  assert.equal(again.el(".plan-restore"), null);
});

/** A page holding 1012, opened on a friend's link to 1011 that is slow to load. */
async function slowLink(t) {
  await withSaved(t, 1012);
  const gate = gated();
  t.after(serve([], gate));
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=1011` });
  await until(() => /shared schedule/.test(page.el("#status").textContent), "the shared link to start");
  return { page, gate };
}

test("tapping Schedule while a shared link loads still shows the shared schedule", async (t) => {
  const { page, gate } = await slowLink(t);
  page.el("#view-schedule").click();
  assert.match(page.el("#status").textContent, /shared schedule/, "nothing says the link is still loading");
  assert.match(page.location.search, /plan=1011/, "a reload would lose the link");
  gate.open();
  await until(() => page.el(".plan-item")?.dataset.classNumber === "1011", "the shared schedule");
  assert.match(page.el(".plan-restore").textContent, /replaced your 1 saved section/);
  assert.match(page.location.search, /plan=1011/);
});

test("a repaint while a shared link loads still says it is loading", async (t) => {
  const { page, gate } = await slowLink(t);
  page.el("#view-schedule").click();
  page.el(".plan-remove").click();
  assert.match(page.el("#status").textContent, /shared schedule/);
  gate.open();
  await until(() => page.el(".plan-item")?.dataset.classNumber === "1011", "the shared schedule");
});

test("a friend's link keeps a generated schedule it replaces", async (t) => {
  await withSaved(t, 1012);
  // As left by Use this schedule: 1013 was set aside, and 1012 is what was chosen.
  const [chosen] = JSON.parse(globalThis.localStorage.getItem("finder.schedule.v1")).items;
  const older = JSON.parse(JSON.stringify(chosen).replaceAll("1012", "1013"));
  globalThis.localStorage.setItem("profscout.setaside.v1", JSON.stringify({ [TERM]: { kind: "plan", items: [older], now: "1012" } }));
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=1011` });
  await until(() => page.el(".plan-restore") && page.el(".plan-item")?.dataset.classNumber === "1011", "the shared schedule");
  const slot = JSON.parse(globalThis.localStorage.getItem("profscout.setaside.v1"))[TERM];
  const numbers = (one) => one.items.map((item) => String(item.section.classNumber));
  assert.deepEqual([numbers(slot), numbers(slot.under)], [["1012"], ["1013"]]);
  // One at a time: the schedule the link replaced, then the one before it.
  const shown = () => page.all(".plan-item").map((node) => node.dataset.classNumber);
  assert.match(page.el(".plan-restore").textContent, /This link replaced your 1 saved section /);
  page.el(".plan-restore button").click();
  assert.deepEqual(shown(), ["1012"]);
  assert.match(page.el(".plan-restore").textContent, /This schedule replaced your 1 saved section /);
  page.el(".plan-restore button").click();
  assert.deepEqual([shown(), page.el(".plan-restore")], [["1013"], null]);
});

test("a link does not write over the only copy of a schedule that could not be set aside", async (t) => {
  await withSaved(t, 1012);
  const store = globalThis.localStorage;
  globalThis.localStorage = { ...store, getItem: (key) => store.getItem(key), setItem: (key, value) => {
    if (key === "profscout.setaside.v1" && value !== "{}") throw new Error("full");
    store.setItem(key, value);
  } };
  t.after(() => { globalThis.localStorage = store; });
  const stored = () => JSON.parse(store.getItem("finder.schedule.v1")).items.map((item) => String(item.section.classNumber));
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=1011` });
  await until(() => page.el(".plan-restore") && page.el(".plan-item")?.dataset.classNumber === "1011", "the shared schedule");
  assert.deepEqual(stored(), ["1012"], "the student's own is still the stored one");
  assert.match(page.el("#status").textContent, /could not store your schedule change/);
  page.all(".plan-restore button").at(-1).click();
  assert.deepEqual(stored(), ["1011"], "dismissed, so the new one can be stored");
});

test("leaving for List and coming back while a shared link loads still shows it", async (t) => {
  const { page, gate } = await slowLink(t);
  page.el("#view-list").click();
  assert.doesNotMatch(page.location.search, /plan=/);
  page.el("#view-schedule").click();
  gate.open();
  await until(() => page.el(".plan-item")?.dataset.classNumber === "1011", "the shared schedule");
  page.el("#view-schedule").click();
  await until(() => /Schedule and linked/.test(page.el("#status").textContent), "an ordinary refresh afterwards");
});

test("a shared link that finishes while List is open leaves List alone", async (t) => {
  const { page, gate } = await slowLink(t);
  page.el("#view-list").click();
  gate.open();
  await until(() => /1011/.test(globalThis.localStorage.getItem("finder.schedule.v1")), "the shared schedule to be saved");
  await settle();
  assert.equal(page.el("#view-list").getAttribute("aria-pressed"), "true");
  assert.equal(page.el(".plan-item"), null);
  page.el("#view-schedule").click();
  assert.equal(page.el(".plan-item").dataset.classNumber, "1011");
});

test("a shared link that Ohio State does not answer for changes nothing", async (t) => {
  await withSaved(t, 1012);
  const saved = globalThis.localStorage.getItem("finder.schedule.v1");
  t.after(stubFetch([
    [/searchableTermsV2/, { data: { data: [{ strm: TERM, descr: "Autumn 2026" }] } }],
    [/\/classes\/search/, () => ({ ok: false, status: 400, json: async () => null })],
    ["data/ratings.json", RATINGS], ["data/seats.json", SEATS_INDEX], [`data/seats-${TERM}.json`, SEATS_TERMS[TERM]],
  ]));
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=1011` });
  await until(() => /did not answer/.test(page.el("#status").textContent), "the outage note");
  assert.equal(globalThis.localStorage.getItem("finder.schedule.v1"), saved);
  assert.match(page.location.search, /plan=1011/, "a reload can still open the link");
  assert.equal(page.all(".plan-item").length, 1);
});

test("the home page gives way to the schedule, and Back returns to it", async (t) => {
  await withSaved(t, 1011);
  const page = await mountApp();
  await until(() => page.el("#welcome-saved").hidden === false, "the saved schedule button");
  page.el("#welcome-saved").click();
  assert.equal(page.el("#welcome").hidden, true);
  assert.equal(page.all(".plan-item").length, 1);
});

test("reloading and opening the schedule keeps the lecture a recitation brings", async (t) => {
  const page = await withSaved(t, 1011);
  page.el("#view-schedule").click();
  await until(() => /refreshed/.test(page.el("#status").textContent), "the first refresh");
  const kept = () => JSON.parse(globalThis.localStorage.getItem("finder.schedule.v1")).items[0].included.map((part) => String(part.section.classNumber));
  assert.deepEqual(kept(), ["1001"]);
  // A new visit: the seat file, which holds the links, has not arrived.
  const again = await mountApp({ url: page.location.href });
  await until(() => again.el(".plan-item"), "the saved schedule");
  again.el("#view-schedule").click();
  await until(() => /refreshed/.test(again.el("#status").textContent), "the second refresh");
  assert.deepEqual(kept(), ["1001"]);
  assert.equal(again.el(".plan-restore"), null);
});

test("a second shared link does not push out the student's own sections", async (t) => {
  await withSaved(t, 1012);
  for (const plan of ["1011", "1013"]) {
    const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=${plan}` });
    await until(() => page.el(".plan-restore") && page.el(".plan-item")?.dataset.classNumber === plan, `the ${plan} link`);
  }
  const slot = JSON.parse(globalThis.localStorage.getItem("profscout.setaside.v1"))[TERM];
  assert.deepEqual(slot.items.map((item) => String(item.section.classNumber)), ["1012"]);
});

test("a class shared with one friend's link comes back after a second link", async (t) => {
  const page = await withSaved(t, 1012);
  page.el('.section[data-class-number="1013"]').click();
  page.el("#detail-body .d-plan").click();
  assert.equal(page.el("#schedule-count").textContent, "2");
  for (const plan of ["1013", "1011"]) {
    const next = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=${plan}` });
    await until(() => next.el(".plan-restore") && next.el(".plan-item")?.dataset.classNumber === plan, `the ${plan} link`);
    if (plan === "1013") assert.match(next.el(".plan-restore").textContent, /replaced your 1 saved section /);
    else {
      assert.match(next.el(".plan-restore").textContent, /replaced your 2 saved sections/);
      next.all(".plan-restore button")[1].click();
      assert.deepEqual(next.all(".plan-item").map((node) => node.dataset.classNumber).sort(), ["1011", "1012", "1013"]);
    }
  }
});

test("a saved recitation with an unnamed TA shows the lecture's professor, once", async (t) => {
  await withSaved(t, 1011);
  const saved = JSON.parse(globalThis.localStorage.getItem("finder.schedule.v1"));
  const card = async () => {
    globalThis.localStorage.setItem("finder.schedule.v1", JSON.stringify(saved));
    const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&view=schedule` });
    await until(() => page.el(".plan-item"), "the saved schedule");
    return page.el(".plan-item").textContent;
  };
  assert.equal((await card()).match(/Paolo Bucci/g).length, 1, "the same person twice");
  for (const meeting of saved.items[0].section.meetings) meeting.instructors = [{ displayName: null, email: null, role: "TA" }];
  assert.match(await card(), /Paolo Bucci/);
});

test("a filter that hides labs does not choose one for the student", async (t) => {
  t.after(serve());
  const before = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  t.after(() => { globalThis.localStorage = before; });
  // Busy Tuesday 10 to 12:30 hides 1011 and 1012, leaving one of the three partners on screen.
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&q=CSE+2221&busy=Tu-600-750` });
  await until(() => page.el('.section[data-class-number="1001"]'), "the lecture row");
  assert.equal(page.el('.section[data-class-number="1011"]'), null, "the filter is on");
  page.el('.section[data-class-number="1001"]').click();
  page.el("#detail-body .d-plan").click();
  const [item] = JSON.parse(globalThis.localStorage.getItem("finder.schedule.v1")).items;
  assert.equal(item.choice, null);
  assert.equal(item.choices.length, 3);
});

test("a save the browser refuses says so", async (t) => {
  t.after(serve());
  const before = globalThis.localStorage;
  globalThis.localStorage = { getItem: () => null, setItem: () => { throw new Error("QuotaExceededError"); } };
  t.after(() => { globalThis.localStorage = before; });
  const page = await mountApp({ query: "CSE 2221", term: TERM });
  await until(() => page.el('.section[data-class-number="1011"]'), "the section row");
  page.el('.section[data-class-number="1011"]').click();
  page.el("#detail-body .d-plan").click();
  assert.match(page.el("#status").textContent, /could not store your schedule/);
  assert.match(page.el("#detail-body").textContent, /could not store your schedule/, "where a phone can see it");
  page.el("#view-schedule").click();
  await until(() => /could not store your schedule/.test(page.el("#status").textContent), "the same warning after the refresh");
});

test("a schedule whose lecture and lab links did not load does not claim they were checked", async (t) => {
  t.after(stubFetch([
    [/searchableTermsV2/, { data: { data: [{ strm: TERM, descr: "Autumn 2026" }] } }],
    [/\/classes\/search/, { data: { totalItems: 1, totalPages: 1, courses: COURSES } }],
    ["data/ratings.json", RATINGS], ["data/seats.json", SEATS_INDEX],
    [`data/seats-${TERM}.json`, { ok: false, status: 500, json: async () => null }],
  ]));
  const before = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  t.after(() => { globalThis.localStorage = before; });
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=1011` });
  await until(() => page.el(".plan-item"), "the shared schedule");
  assert.match(page.el("#status").textContent, /could not be checked/);
  assert.doesNotMatch(page.el(".plan-ok").textContent, /^No time conflicts\.$/);
});

test("a class saved in another tab joins this one instead of being erased", async (t) => {
  const page = await withSaved(t, 1012);
  const item = JSON.parse(globalThis.localStorage.getItem("finder.schedule.v1")).items[0];
  const other = JSON.parse(JSON.stringify(item).replaceAll("1012", "1013"));
  globalThis.localStorage.setItem("finder.schedule.v1", JSON.stringify({ version: 1, items: [item, other] }));
  fire(page.window, "storage", { key: "finder.schedule.v1" });
  assert.equal(page.el("#schedule-count").textContent, "2");
  page.el("#view-schedule").click();
  // 1013 also belongs to lecture 1002, which this course does not offer.
  await until(() => /linked section 1002/.test(page.el("#status").textContent), "the refresh");
  assert.match(globalThis.localStorage.getItem("finder.schedule.v1"), /1013/);

  globalThis.localStorage.setItem("finder.schedule.v1", JSON.stringify({ version: 1, items: [other] }));
  fire(page.window, "storage", { key: "finder.schedule.v1" });
  assert.deepEqual(page.all(".plan-item").map((node) => node.dataset.classNumber), ["1013"]);
  assert.match(page.location.search, /plan=1013(&|$)/, "a reload must not read the old address as a shared link");
});

test("a link for a term that is no longer listed opens nothing", async (t) => {
  await withSaved(t, 1012);
  const saved = globalThis.localStorage.getItem("finder.schedule.v1");
  const page = await mountApp({ url: "https://aireethebot.github.io/ProfScout/?term=1258&plan=1011&view=schedule" });
  await until(() => /term that is not available/.test(page.el("#status").textContent), "the note");
  await settle(5);
  assert.equal(globalThis.localStorage.getItem("finder.schedule.v1"), saved, "class numbers are reused, so 1011 is another class now");
  assert.equal(page.el(".plan-restore"), null);
  assert.deepEqual(page.all(".plan-item").map((node) => node.dataset.classNumber), ["1012"]);
});

test("a link that failed to load stays in the address after Schedule is tapped", async (t) => {
  await withSaved(t, 1012);
  t.after(stubFetch([
    [/searchableTermsV2/, { data: { data: [{ strm: TERM, descr: "Autumn 2026" }] } }],
    [/\/classes\/search/, () => ({ ok: false, status: 400, json: async () => null })],
    ["data/ratings.json", RATINGS], ["data/seats.json", SEATS_INDEX], [`data/seats-${TERM}.json`, SEATS_TERMS[TERM]],
  ]));
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=1011` });
  await until(() => /did not answer/.test(page.el("#status").textContent), "the outage note");
  page.el("#view-schedule").click();
  assert.match(page.location.search, /plan=1011/);
  page.el(".plan-remove").click();
  assert.doesNotMatch(page.location.search, /plan=1011/, "an edit makes the address the student's own again");
});

test("Save in this tab is not Remove after another tab saved the same class", async (t) => {
  t.after(serve());
  const before = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  t.after(() => { globalThis.localStorage = before; });
  const page = await mountApp({ query: "CSE 2221", term: TERM });
  await until(() => page.el('.section[data-class-number="1011"]'), "the section row");
  page.el('.section[data-class-number="1011"]').click();
  page.el("#detail-body .d-plan").click();
  const saved = globalThis.localStorage.getItem("finder.schedule.v1");
  page.el("#detail-body .d-plan").click();
  assert.equal(page.el("#detail-body .d-plan").textContent, "Save");

  const button = page.el("#detail-body .d-plan");
  // A search on its way has let go of the selection, with the class still on screen.
  const served = globalThis.fetch;
  globalThis.fetch = (url, init) => (/classes.search/.test(String(url)) ? new Promise(() => {}) : served(url, init));
  page.el("#q").value = "MATH 1151";
  fire(page.el("#search"), "submit");
  globalThis.localStorage.setItem("finder.schedule.v1", saved);
  fire(page.window, "storage", { key: "finder.schedule.v1" });
  assert.equal(page.el("#detail-body .d-plan").textContent, "Saved", "the button says what pressing it will do");
  assert.equal(page.el("#detail-body .d-plan"), button, "the same button, so focus and the pane stay put");
});

test("a link opened in another tab offers the replaced classes back here too", async (t) => {
  const page = await withSaved(t, 1012);
  page.el("#view-schedule").click();
  await until(() => page.el(".plan-item"), "the schedule");
  const [mine] = JSON.parse(globalThis.localStorage.getItem("finder.schedule.v1")).items;
  const theirs = JSON.parse(JSON.stringify(mine).replaceAll("1012", "1011"));
  // The order the other tab writes them in.
  globalThis.localStorage.setItem("finder.schedule.v1", JSON.stringify({ version: 1, items: [theirs] }));
  fire(page.window, "storage", { key: "finder.schedule.v1" });
  globalThis.localStorage.setItem("profscout.setaside.v1", JSON.stringify({ [TERM]: { kind: "link", items: [mine], now: "1011" } }));
  fire(page.window, "storage", { key: "profscout.setaside.v1" });
  assert.match(page.el(".plan-restore").textContent, /replaced your 1 saved section/);
});

test("an edit after a refused link puts the right term in the address", async (t) => {
  await withSaved(t, 1012);
  const page = await mountApp({ url: "https://aireethebot.github.io/ProfScout/?term=1258&plan=1011&view=schedule" });
  await until(() => /not available/.test(page.el("#status").textContent), "the note");
  assert.match(page.location.search, /term=1258/, "a reload can still try the link");
  page.el(".plan-remove").click();
  assert.match(page.location.search, new RegExp(`term=${TERM}`));
});

test("another tab saving a different class leaves the open pane alone", async (t) => {
  const page = await withSaved(t, 1012);
  const [mine] = JSON.parse(globalThis.localStorage.getItem("finder.schedule.v1")).items;
  const other = JSON.parse(JSON.stringify(mine).replaceAll("1012", "4444"));
  const button = page.el("#detail-body .d-plan");
  globalThis.localStorage.setItem("finder.schedule.v1", JSON.stringify({ version: 1, items: [mine, other] }));
  fire(page.window, "storage", { key: "finder.schedule.v1" });
  assert.equal(page.el("#schedule-count").textContent, "2");
  assert.equal(page.el("#detail-body .d-plan"), button, "the pane was not rebuilt under the reader");
});

test("a pane that was closed stays closed when another tab saves", async (t) => {
  const page = await withSaved(t, 1012);
  page.el("#detail-back").click();
  assert.doesNotMatch(page.location.search, /class=/);
  globalThis.localStorage.setItem("finder.schedule.v1", JSON.stringify({ version: 1, items: [] }));
  fire(page.window, "storage", { key: "finder.schedule.v1" });
  assert.doesNotMatch(page.location.search, /class=/);
});

test("another tab's change before the terms load leaves a shared link's term alone", async (t) => {
  await withSaved(t, 1012);
  const served = globalThis.fetch;
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  globalThis.fetch = async (url, init) => { if (/searchableTerms/.test(String(url))) await held; return served(url, init); };
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=1011&view=schedule` });
  fire(page.window, "storage", { key: "profscout.setaside.v1" });
  assert.match(page.location.search, new RegExp(`term=${TERM}`));
  release();
  await until(() => page.el(".plan-item"), "the shared schedule");
});

/** Storage that refuses writes while `full` is set. */
function flakyStorage(t) {
  const before = globalThis.localStorage;
  const store = memoryStorage();
  const flaky = { full: false, getItem: store.getItem, setItem: (key, value) => { if (flaky.full) throw new Error("QuotaExceededError"); store.setItem(key, value); } };
  globalThis.localStorage = flaky;
  t.after(() => { globalThis.localStorage = before; });
  return flaky;
}

async function flakyPage(t, gate = null) {
  t.after(serve([], gate));
  const storage = flakyStorage(t);
  const page = await mountApp({ query: "CSE 2221", term: TERM });
  await until(() => page.el('.section[data-class-number="1011"]'), "the section rows");
  const open = (number) => page.el(`.section[data-class-number="${number}"]`).click();
  const save = () => page.el("#detail-body .d-plan").click();
  const line = () => page.el("#status").textContent;
  const warned = () => Boolean(page.el("#detail-body .d-warning"));
  return { page, storage, open, save, line, warned };
}
const WARNING = /could not store your schedule/;

test("a refresh that cannot be stored does not warn about a change nobody made", async (t) => {
  const { page, storage, open, save, line, warned } = await flakyPage(t);
  open(1012);
  save();
  storage.full = true;
  page.el("#view-schedule").click();
  await until(() => /refreshed|linked section/.test(line()), "the refresh");
  assert.doesNotMatch(line(), WARNING);
  page.el("#view-list").click();
  open(1011);
  assert.equal(warned(), false);
});

test("a shared link that cannot be stored warns", async (t) => {
  t.after(serve());
  flakyStorage(t).full = true;
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=1011` });
  await until(() => page.el(".plan-item"), "the shared schedule");
  assert.match(page.el("#status").textContent, WARNING);
});

test("a save that works puts back the line the warning replaced", async (t) => {
  const { page, storage, open, save, line, warned } = await flakyPage(t);
  const counts = line();
  const kind = page.el("#status").dataset.kind;
  open(1011);
  storage.full = true;
  save();
  save();
  assert.match(line(), WARNING);
  assert.equal(page.el("#status").dataset.kind, "error");
  storage.full = false;
  save();
  assert.equal(line(), counts, "two failures still remember the line before the first");
  assert.equal(page.el("#status").dataset.kind, kind);
  assert.equal(warned(), false);
});

test("a line written since the warning is not replaced by an older one", async (t) => {
  const { page, storage, open, save, line } = await flakyPage(t);
  const counts = line();
  open(1011);
  storage.full = true;
  save();
  page.el("#view-schedule").click();
  await until(() => page.el(".plan-remove"), "the schedule");
  page.el(".plan-remove").click();
  assert.match(line(), WARNING);
  // A search on its way keeps List from repainting, so the warning stays up.
  const served = globalThis.fetch;
  globalThis.fetch = (url, init) => (/classes.search/.test(String(url)) ? new Promise(() => {}) : served(url, init));
  page.el("#q").value = "MATH 1151";
  fire(page.el("#search"), "submit");
  const now = line();
  storage.full = false;
  const button = page.el("#detail-body .d-plan");
  if (button) button.click();
  assert.equal(line(), now);
  assert.notEqual(line(), counts);
});

test("a refresh that stores a failed save clears the warning on List too", async (t) => {
  const gate = gated();
  const { page, storage, open, save, line, warned } = await flakyPage(t, gate);
  open(1011);
  page.el("#view-schedule").click();
  page.el("#view-list").click();
  open(1011);
  save();
  page.el("#view-schedule").click();
  page.el("#view-list").click();
  const counts = line();
  open(1012);
  storage.full = true;
  save();
  assert.match(line(), WARNING);
  storage.full = false;
  gate.open();
  await until(() => !WARNING.test(line()), "the line to clear");
  assert.equal(line(), counts);
  open(1013);
  assert.equal(warned(), false);
});

test("a refresh that stores a failed save clears the warning in the open pane", async (t) => {
  const gate = gated();
  const { page, storage, open, save, warned } = await flakyPage(t, gate);
  open(1011);
  save();
  page.el("#view-schedule").click();
  page.el("#view-list").click();
  open(1012);
  storage.full = true;
  save();
  assert.equal(warned(), true);
  // Photos and grades redraw the pane once when they land.
  await settle();
  const heading = page.el("#detail-body .d-name");
  storage.full = false;
  gate.open();
  await until(() => !warned(), "the notice to go");
  assert.equal(page.el("#detail-body .d-name"), heading, "the pane was not redrawn");
});

for (const other of [false, true]) test(`the pane's warning stays when another tab's save dropped ${other ? "a class not on screen" : "the class"}`, async (t) => {
  const gate = gated();
  const { page, storage, open, save, line, warned } = await flakyPage(t, gate);
  open(1011);
  save();
  // Twice, so that two refreshes are on their way.
  for (let i = 0; i < 2; i += 1) {
    page.el("#view-schedule").click();
    page.el("#view-list").click();
  }
  open(1012);
  storage.full = true;
  save();
  if (other) open(1013);
  await settle();
  storage.full = false;
  fire(page.window, "storage", { key: "finder.schedule.v1" });
  gate.open();
  await until(() => !WARNING.test(line()), "the refresh");
  await settle();
  assert.equal(page.el("#schedule-count").textContent, "1");
  assert.equal(warned(), true, "the class really was not stored");
});

/** The saved schedule, reopened with the ratings, and the course codes if asked, held back. */
async function reopenedWithout(t, { codes = false, fail = false } = {}) {
  await withSaved(t, 1011);
  const served = globalThis.fetch;
  const ratings = gated();
  const late = gated();
  let asked = 0;
  globalThis.fetch = async (url, init) => {
    if (/ratings\.json/.test(String(url))) {
      asked += 1;
      await ratings.wait;
      if (fail) return { ok: false, status: 404, json: async () => null };
    }
    if (codes && /ratings-courses\.json/.test(String(url))) await late.wait;
    return served(url, init);
  };
  t.after(() => { globalThis.fetch = served; });
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&view=schedule` });
  await until(() => page.el(".plan-open"), "the saved class");
  const open = () => page.el('.plan-open[data-class-number="1011"]').click();
  open();
  await settle();
  return { page, open, ratings, late, asked: () => asked, reviews: () => page.all("#detail-body .review-details").length };
}

test("reviews appear when the ratings land after everything else", async (t) => {
  const { page, ratings, reviews } = await reopenedWithout(t);
  assert.equal(reviews(), 0);
  const heading = page.el("#detail-body .d-name");
  const seats = page.all("#detail-body .d-block").length;
  assert.match(heading.querySelector(".teacher-link").href, /search/);
  ratings.open();
  await until(() => reviews(), "the reviews");
  await settle();
  assert.equal(reviews(), 1);
  assert.equal(page.el("#detail-body .d-name"), heading, "nothing else in the pane was redrawn");
  assert.equal(page.all("#detail-body .d-block").length, seats);
  assert.match(heading.querySelector(".teacher-link").href, /professor\/\d+/, "the name leads to the profile now");
  assert.equal(page.all("#detail-body .d-scope").length, 1);
});

test("reviews do not wait for the course codes, and the codes line still follows", async (t) => {
  const { page, ratings, late, reviews } = await reopenedWithout(t, { codes: true });
  ratings.open();
  await until(() => reviews(), "the reviews, without the codes");
  assert.equal(page.all("#detail-body .d-scope").length, 0);
  late.open();
  await until(() => page.all("#detail-body .d-scope").length, "the codes line");
  assert.equal(reviews(), 1);
});

test("a ratings file that failed is not fetched again by each class opened", async (t) => {
  const { open, ratings, asked, reviews } = await reopenedWithout(t, { fail: true });
  ratings.open();
  await settle();
  const before = asked();
  for (let i = 0; i < 3; i += 1) { open(); await settle(); }
  assert.equal(asked(), before);
  assert.equal(reviews(), 0);
});

for (const during of [false, true]) test(`reviews appear when a retry works for a class opened ${during ? "during" : "before"} it`, async (t) => {
  t.after(serve());
  const served = globalThis.fetch;
  const retry = gated();
  let asked = 0;
  let working = false;
  globalThis.fetch = async (url, init) => {
    // The second search stays on its way, so only the ratings can fill the pane.
    if (working && /classes.search/.test(String(url))) return new Promise(() => {});
    if (!/ratings\.json/.test(String(url))) return served(url, init);
    asked += 1;
    if (!working) return { ok: false, status: 404, json: async () => null };
    await retry.wait;
    return served(url, init);
  };
  const page = await mountApp({ query: "CSE 2221", term: TERM });
  await until(() => page.el('.section[data-class-number="1011"]'), "the section rows");
  const open = () => page.el('.section[data-class-number="1011"]').click();
  const reviews = () => page.all("#detail-body .review-details").length;
  if (!during) open();
  await settle();
  working = true;
  const before = asked;
  page.el("#q").value = "MATH 1151";
  fire(page.el("#search"), "submit");
  await until(() => asked > before, "the retry");
  if (during) open();
  await settle();
  assert.ok(page.el("#detail-body .d-name"), "the class is open");
  assert.equal(reviews(), 0);
  retry.open();
  await until(() => reviews(), "the reviews");
  await settle();
  assert.equal(reviews(), 1);
  assert.equal(asked, before + 1, "opening the class asked for nothing itself");
});

test("the home page's saved link follows another tab", async (t) => {
  await withSaved(t, 1012);
  const saved = globalThis.localStorage.getItem("finder.schedule.v1");
  const empty = JSON.stringify({ version: 1, items: [] });
  globalThis.localStorage.setItem("finder.schedule.v1", empty);
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}` });
  await until(() => page.el("#w-stats").textContent !== "", "the home page");
  const link = page.el("#welcome-saved");
  const sync = (value) => { globalThis.localStorage.setItem("finder.schedule.v1", value); fire(page.window, "storage", { key: "finder.schedule.v1" }); };
  assert.equal(link.hidden, true);
  sync(saved);
  assert.equal(link.hidden, false);
  assert.match(page.el("#welcome-saved-note").textContent, /^1 saved section for/);
  link.focus();
  sync(saved.replaceAll(`"term":"${TERM}"`, '"term":"1272"'));
  assert.equal(link.hidden, true, "another term's classes are not this one's");
  assert.equal(page.document.activeElement, page.el("#welcome-plan"), "focus is not dropped with the link");
});

test("a shared link that lands on the home page shows the saved link", async (t) => {
  const gate = gated();
  t.after(serve([], gate));
  flakyStorage(t);
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=1011` });
  await until(() => page.el("#term").value === TERM, "the terms");
  page.el("#view-list").click();
  assert.equal(page.el("#welcome-saved").hidden, true);
  gate.open();
  await until(() => page.el("#schedule-count").textContent === "1", "the link's classes");
  await until(() => page.el("#welcome-saved").hidden === false, "the saved link");
});

test("a shared link that could not be stored is not called saved on the home page", async (t) => {
  const gate = gated();
  t.after(serve([], gate));
  flakyStorage(t).full = true;
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=1011` });
  await until(() => page.el("#term").value === TERM, "the terms");
  page.el("#view-list").click();
  gate.open();
  await until(() => page.el("#schedule-count").textContent === "1", "the link's classes");
  await settle(3);
  assert.equal(page.el("#welcome-saved").hidden, true);
});

// 1013 enrolls you in 1001 and in 1002, as a recitation with its own lab does.
// 1002 meets when 1060 does, so losing it hides a real clash.
async function choosingALab(t, { listed = true } = {}) {
  const other = taught(1002, ["monday"], "2:00 PM", "3:50 PM", ["Paolo Bucci"], { component: "Laboratory" });
  const clash = entry("MATH", "1151", "Calculus", [taught(1060, ["monday"], "3:00 PM", "3:55 PM", ["Ann Taylor"])]);
  t.after(serve());
  const served = globalThis.fetch;
  globalThis.fetch = async (raw, init) => {
    const q = /classes.search/.test(String(raw)) ? new URL(raw).searchParams.get("q") : "";
    const only = q === "1002" && listed ? [{ ...COURSES[0], sections: [other] }] : q === "1060" ? [clash] : null;
    return only ? { ok: true, status: 200, json: async () => ({ data: { totalItems: 1, totalPages: 1, courses: only } }) } : served(raw, init);
  };
  const before = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  t.after(() => { globalThis.localStorage = before; });
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=1001,1060` });
  await until(() => page.all(".plan-choice-button").length, "the choices");
  return page;
}
const pickLab = (page) => page.all(".plan-choice-button").find((button) => /1013/.test(button.textContent)).click();
const SAVED = "finder.schedule.v1";

test("a picked section brings the other section it signs you up for", async (t) => {
  const page = await choosingALab(t);
  assert.equal(page.el(".plan-conflicts"), null);
  pickLab(page);
  assert.match(page.el('.plan-item[data-class-number="1001"]').textContent, /Includes sections 1013, 1002/);
  assert.match(page.el(".plan-conflicts").textContent, /overlap on Mon/);
  assert.ok(page.all(".plan-week .cal-item").some((block) => block.dataset.classNumber === "1002"));
  const held = globalThis.localStorage.getItem(SAVED);
  page.el("#view-schedule").click();
  await until(() => /refreshed/.test(page.el("#status").textContent), "the refresh");
  assert.equal(globalThis.localStorage.getItem(SAVED), held, "a refresh keeps the pick and what it brings");
  // The link names the pick alone, and opens as the same three sections.
  assert.match(page.location.search, /plan=1013%2C1060|plan=1060%2C1013/);
});

test("a schedule saved without that section says so, and Schedule loads it", async (t) => {
  const page = await choosingALab(t);
  pickLab(page);
  const saved = JSON.parse(globalThis.localStorage.getItem(SAVED));
  for (const item of saved.items) for (const part of [...item.choices, item.choice]) if (part) delete part.brings;
  globalThis.localStorage.setItem(SAVED, JSON.stringify(saved));
  const later = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&view=schedule` });
  await until(() => /You also get section 1002, not shown here\. Press Schedule/.test(later.el(".plan-missing")?.textContent), "the warning");
  assert.doesNotMatch(later.el(".plan-ok").textContent, /^No time conflicts\.$/);
  later.el("#view-schedule").click();
  await until(() => later.el(".plan-conflicts"), "the clash");
  assert.match(later.el('.plan-item[data-class-number="1001"]').textContent, /1013, 1002/);
});

test("a section Ohio State does not list is named, never passed over", async (t) => {
  const page = await choosingALab(t, { listed: false });
  pickLab(page);
  assert.match(page.el(".plan-missing").textContent, /You also get section 1002.*does not list it/);
  page.el("#view-schedule").click();
  await until(() => /Ohio State does not list linked section 1002/.test(page.el("#status").textContent), "the status to say so too");
});

test("saving the lab keeps a different recitation picked for the lecture", async (t) => {
  const page = await choosingALab(t);
  page.all(".plan-choice-button").find((button) => /1011/.test(button.textContent)).click();
  const saved = JSON.parse(globalThis.localStorage.getItem(SAVED));
  const lecture = saved.items.find((item) => String(item.section.classNumber) === "1001");
  // The other lab, saved on its own with 1013 as its way in, as the last version did.
  const lab = lecture.choices.find((part) => String(part.section.classNumber) === "1013");
  const [other] = lab.brings;
  saved.items.push({ ...other, term: TERM, included: [], choices: [], choice: { course: lab.course, section: lab.section } });
  globalThis.localStorage.setItem(SAVED, JSON.stringify(saved));
  const later = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&view=schedule` });
  await until(() => later.all(".plan-item").length === 3, "the three saved classes");
  later.el("#status").textContent = "";
  later.el("#view-schedule").click();
  await until(() => /refreshed|Could not load/.test(later.el("#status").textContent), "the refresh");
  const items = JSON.parse(globalThis.localStorage.getItem(SAVED)).items;
  assert.ok(items.some((item) => String(item.choice?.section.classNumber) === "1011"), "the pick is still there");
  assert.equal(later.el("#schedule-count").textContent, String(items.length));
});

test("a class that turns out to come with another leaves the count and the address right", async (t) => {
  const page = await choosingALab(t);
  pickLab(page);
  const saved = JSON.parse(globalThis.localStorage.getItem(SAVED));
  const lecture = saved.items.find((item) => String(item.section.classNumber) === "1001");
  const [other] = lecture.choice.brings;
  delete lecture.choice.brings;
  saved.items.push({ ...other, term: TERM, included: [], choices: [], choice: null });
  globalThis.localStorage.setItem(SAVED, JSON.stringify(saved));
  const later = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&view=schedule` });
  await until(() => later.all(".plan-item").length === 3, "the three saved classes");
  later.el("#view-schedule").click();
  await until(() => later.all(".plan-item").length === 2, "the merge");
  assert.equal(later.el("#schedule-count").textContent, "2");
  assert.doesNotMatch(later.location.search, /1002/);
});

test("a time conflict does not hide a missing section", async (t) => {
  const page = await choosingALab(t, { listed: false });
  pickLab(page);
  const saved = JSON.parse(globalThis.localStorage.getItem(SAVED));
  saved.items.push({ term: TERM, course: { subject: "ART", catalogNumber: "1000" }, section: taught(1061, ["monday"], "3:00 PM", "3:55 PM", ["Ann Taylor"]) });
  globalThis.localStorage.setItem(SAVED, JSON.stringify(saved));
  const later = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&view=schedule` });
  await until(() => later.el(".plan-missing"), "the missing section");
  assert.ok(later.el(".plan-conflicts"));
});

for (const alone of [false, true]) test(`saving another recitation from search switches to it${alone ? ", even when the search leaves out the lecture" : ""}`, async (t) => {
  t.after(serve());
  const before = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  t.after(() => { globalThis.localStorage = before; });
  const page = await mountApp({ query: "CSE 2221", term: TERM });
  const save = async (number) => {
    if (page.el("#view-schedule").getAttribute("aria-pressed") === "true") page.el("#view-list").click();
    await until(() => page.el(`.section[data-class-number="${number}"]`), "the row");
    page.el(`.section[data-class-number="${number}"]`).click();
    page.el("#detail-body .d-plan").click();
  };
  await save("1001");
  page.el("#view-schedule").click();
  await until(() => page.all(".plan-choice-button").length === 3, "the choices");
  page.all(".plan-choice-button")[0].click();
  if (alone) {
    page.el("#q").value = "1012";
    fire(page.el("#search"), "submit");
    await until(() => page.all(".section").length === 1, "the one row");
  }
  await save("1012");
  assert.equal(page.el("#schedule-count").textContent, "1");
  const [item, ...rest] = JSON.parse(globalThis.localStorage.getItem(SAVED)).items;
  assert.equal(rest.length, 0);
  assert.equal(String(item.section.classNumber), "1012");
  assert.deepEqual(item.included.map((part) => String(part.section.classNumber)), ["1001"]);
});

test("a second and third recitation saved from search switch too, and a lab is added beside them", async (t) => {
  t.after(serve());
  const before = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  t.after(() => { globalThis.localStorage = before; });
  const page = await mountApp({ query: "CSE 2221", term: TERM });
  const save = async (number) => {
    await until(() => page.el(`.section[data-class-number="${number}"]`), "the row");
    page.el(`.section[data-class-number="${number}"]`).click();
    page.el("#detail-body .d-plan").click();
  };
  const saved = () => JSON.parse(globalThis.localStorage.getItem(SAVED)).items.map((item) => String(item.section.classNumber));
  await save("1011");
  for (const [from, to] of [["1011", "1012"], ["1012", "1011"]]) {
    await save(to);
    assert.deepEqual(saved(), [to]);
    assert.equal(page.el("#schedule-count").textContent, "1");
    assert.ok(page.el("#status").textContent.startsWith(`Switched from section ${from} to ${to}. `));
    assert.equal(page.el("#status").dataset.kind, "info");
  }
  // A lab into the same lecture can be taken with the recitation.
  await save("1013");
  assert.deepEqual(saved(), ["1011", "1013"]);
});

test("putting mine back after a friend's link does not mix the two", async (t) => {
  await withSaved(t, 1012);
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=1011` });
  await until(() => page.el(".plan-restore"), "the bar");
  assert.deepEqual(page.all(".plan-restore button").map((button) => button.textContent),
    ["Put my old schedule back", "Add my 1 to this one", "Dismiss"]);
  page.el(".plan-restore button").click();
  assert.deepEqual(page.all(".plan-item").map((node) => node.dataset.classNumber), ["1012"]);
  assert.equal(page.el(".plan-restore"), null);
});

test("the schedule dates its seat counts, and Share keeps its focus", async (t) => {
  const page = await withSaved(t, 1012);
  page.el("#view-schedule").click();
  await until(() => /refreshed/.test(page.el("#status").textContent), "the refresh");
  assert.match(page.el(".plan-dated").textContent, /^Seats as of \w+ \d+/);
  const share = page.all(".plan-action").find((button) => button.textContent === "Share");
  const before = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => {} } });
  t.after(() => (before ? Object.defineProperty(navigator, "clipboard", before) : delete navigator.clipboard));
  share.focus();
  share.click();
  await until(() => page.el("#status").textContent === "Schedule link copied.", "the note");
  assert.equal(page.document.activeElement, share);
  assert.ok(share.isConnected);
});

test("the student's own old address is not taken for someone's link", async (t) => {
  const page = await withSaved(t, 1012);
  page.el("#view-schedule").click();
  assert.deepEqual(page.history.state, { own: true });
  // Left on 1011, and since then another tab saved 1012 in its place.
  const again = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=1011&view=schedule`, state: { own: true } });
  await until(() => again.el(".plan-item"), "the schedule");
  assert.deepEqual(again.all(".plan-item").map((node) => node.dataset.classNumber), ["1012"]);
  assert.equal(again.el(".plan-restore"), null);
  assert.match(again.location.search, /plan=1012/);
});

const ASIDE = "profscout.setaside.v1";
const shownOn = (page) => page.all(".plan-item").map((node) => node.dataset.classNumber).sort();
const press = (page, words) => page.all(".plan-restore button").find((button) => button.textContent.startsWith(words)).click();
async function opened(plan) {
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=${plan}` });
  await until(() => shownOn(page).join() === plan && !/Refreshing/.test(page.el("#status").textContent), `the ${plan} link`);
  return page;
}

test("a friend's link and then a longer one both leave with the friend", async (t) => {
  await withSaved(t, 1012);
  await opened("1011");
  const page = await opened("1011,1013");
  press(page, "Put my old");
  assert.deepEqual(shownOn(page), ["1012"]);
});

test("a dismissed link does not stay when the schedule before it comes back", async (t) => {
  await withSaved(t, 1012);
  const [chosen] = JSON.parse(globalThis.localStorage.getItem("finder.schedule.v1")).items;
  const older = JSON.parse(JSON.stringify(chosen).replaceAll("1012", "1013"));
  globalThis.localStorage.setItem(ASIDE, JSON.stringify({ [TERM]: { kind: "plan", items: [older], now: "1012", made: "1012" } }));
  const page = await opened("1011");
  press(page, "Dismiss");
  press(page, "Put my old");
  assert.deepEqual([shownOn(page), page.el(".plan-restore")], [["1013"], null]);
});

test("what the student kept from a link is theirs when the next one opens", async (t) => {
  await withSaved(t, 1012);
  const page = await opened("1011");
  press(page, "Add my");
  assert.equal(JSON.parse(globalThis.localStorage.getItem(ASIDE) ?? "{}")[TERM], undefined);
  const next = await opened("1013");
  assert.match(next.el(".plan-restore").textContent, /replaced your 2 saved sections/);
});

test("a tab told of a set aside before its schedule does not throw it away", async (t) => {
  const page = await withSaved(t, 1012);
  page.el("#view-schedule").click();
  await until(() => /refreshed/.test(page.el("#status").textContent), "the schedule");
  const { items } = JSON.parse(globalThis.localStorage.getItem("finder.schedule.v1"));
  globalThis.localStorage.setItem(ASIDE, JSON.stringify({ [TERM]: { kind: "link", items, now: "1011" } }));
  fire(page.window, "storage", { key: ASIDE });
  assert.equal(JSON.parse(globalThis.localStorage.getItem(ASIDE))[TERM].items.length, 1);
});

test("a schedule emptied in another tab stays empty on the way back", async (t) => {
  await withSaved(t, 1012);
  globalThis.localStorage.setItem("finder.schedule.v1", JSON.stringify({ version: 1, items: [] }));
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&plan=1012&view=schedule`, state: { own: true } });
  await until(() => page.el(".plan-empty"), "the empty schedule");
  assert.doesNotMatch(page.location.search, /plan=/);
});

test("a class opened while the schedule refreshes stays open", async (t) => {
  const page = await withSaved(t, 1012);
  page.el("#view-schedule").click();
  page.el('.plan-open[data-class-number="1012"]').click();
  assert.ok(page.el("#results .is-selected"));
  await until(() => !/Refreshing/.test(page.el("#status").textContent), "the refresh");
  assert.equal(page.el("#results .is-selected")?.dataset.classNumber, "1012");
  assert.equal(page.el("#detail .detail-idle"), null);
});

test("a class added by hand stays when a link that also names it is taken back", async (t) => {
  await withSaved(t, 1012);
  const [chosen] = JSON.parse(globalThis.localStorage.getItem("finder.schedule.v1")).items;
  const older = JSON.parse(JSON.stringify(chosen).replaceAll("1012", "1015"));
  const own = JSON.parse(JSON.stringify(chosen).replaceAll("1012", "1011"));
  // Their generated schedule was 1012, and they added 1011 to it by hand.
  globalThis.localStorage.setItem("finder.schedule.v1", JSON.stringify({ version: 1, items: [chosen, own] }));
  globalThis.localStorage.setItem(ASIDE, JSON.stringify({ [TERM]: { kind: "plan", items: [older], now: "1012", made: "1012" } }));
  const page = await opened("1011,1012,1013");
  press(page, "Put my old");
  assert.deepEqual(shownOn(page), ["1011", "1015"]);
});
