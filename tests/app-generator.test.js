import test from "node:test";
import assert from "node:assert/strict";

import { mountApp, fire, settle, until } from "./dom.js";
import { stubFetch } from "./helpers.js";
import { RATINGS, SEATS_INDEX, SEATS_TERMS, entry, taught } from "./fixtures.js";

const TERM = "1268";
const CSE = entry("CSE", "2221", "Software 1", [
  taught(1101, ["monday", "wednesday"], "10:00 AM", "10:55 AM", ["Paolo Bucci"]),
  taught(1102, ["monday", "wednesday"], "1:00 PM", "1:55 PM", ["Paolo Bucci"]),
]);
const MATH = entry("MATH", "1151", "Calculus 1", [
  taught(2001, ["tuesday", "thursday"], "10:00 AM", "10:55 AM", ["Diana Ikenberry Kline"]),
  taught(2002, ["monday", "wednesday"], "10:00 AM", "10:55 AM", ["Diana Ikenberry Kline"]),
]);
const ENGLISH = [
  entry("ENGLISH", "1110.01", "First-Year English Composition", [
    taught(3001, [], null, null, ["Online Teacher"], { instructionMode: "Distance Learning" }),
  ]),
  entry("ENGLISH", "1110.02", "First-Year English Composition", [
    taught(3002, [], null, null, ["Online Teacher"], { instructionMode: "Distance Learning" }),
  ]),
];
const COURSE_INDEX = {
  terms: { [TERM]: { subjects: [
    { code: "CSE", name: "Computer Science and Engineering", courses: [["2221", "Software 1", 4, 4]] },
    { code: "MATH", name: "Mathematics", courses: [["1151", "Calculus 1", 5, 5]] },
    { code: "ENGLISH", name: "English", courses: [
      ["1110.01", "First-Year English Composition", 3, 3],
      ["1110.02", "First-Year English Composition", 3, 3],
    ] },
  ] } },
};

function serve({ asked = [], failing = new Set() } = {}) {
  return stubFetch([
    [/searchableTermsV2/, { data: { data: [{ strm: TERM, descr: "Autumn 2026" }] } }],
    [/\/classes\/search/, (raw) => {
      const url = new URL(raw);
      const subject = url.searchParams.get("subject")?.toUpperCase();
      asked.push(subject);
      // A subject named here answers 503 once, then recovers.
      if (failing.delete(subject)) return { ok: false, status: 503, json: async () => ({}) };
      const courses = subject === "CSE" ? [CSE] : subject === "MATH" ? [MATH] : subject === "ENGLISH" ? ENGLISH : [];
      return { data: { totalItems: courses.length, totalPages: 1, courses } };
    }],
    ["data/ratings.json", RATINGS],
    ["data/courses.json", COURSE_INDEX],
    ["data/seats.json", SEATS_INDEX],
    [`data/seats-${TERM}.json`, SEATS_TERMS[TERM]],
    ["data/grades.json", { ok: false, status: 404, json: async () => null }],
  ]);
}

test("the schedule view generates and adopts a ranked multi-course schedule", async (t) => {
  t.after(serve());
  const page = await mountApp();
  await until(() => page.el("#term").options.length, "the term list");

  page.el("#view-schedule").click();
  page.el(".plan-generate").click();
  assert.match(page.el(".generator").textContent, /Build a conflict-free schedule/);

  for (const code of ["CSE 2221", "MATH 1151"]) {
    page.el("#gen-course").value = code;
    fire(page.el(".gen-add"), "submit");
    await until(() => page.all(".gen-course-chip").length >= (code.startsWith("CSE") ? 1 : 2), `${code} to be added`);
  }
  assert.equal(page.all(".gen-course-chip").length, 2);

  fire(page.el(".gen-preferences"), "submit");
  await until(() => page.el(".gen-result"), "a generated schedule");
  assert.match(page.el("#status").textContent, /conflict-free schedules/);
  assert.doesNotMatch(page.el(".gen-result").textContent, / 1101 ·.* 2002 ·/s,
    "the overlapping pair is not offered together");

  page.el(".gen-pin").click();
  await until(() => page.el(".gen-pin.is-pinned"), "the pinned course to be regenerated");
  assert.equal(page.el(".gen-pin.is-pinned").getAttribute("aria-pressed"), "true");

  page.el(".gen-use").click();
  assert.equal(page.all(".plan-item").length, 2);
  assert.equal(page.el("#schedule-count").textContent, "2");
  assert.match(page.el("#status").textContent, /Using generated schedule with 2 courses/);
});

test("the builder's courses come back after a reload", async (t) => {
  t.after(serve());
  const before = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  t.after(() => { globalThis.localStorage = before; });

  const first = await mountApp({ url: "https://aireethebot.github.io/ProfScout/?view=generator" });
  await until(() => first.el("#gen-course"), "the builder");
  first.el("#gen-course").value = "CSE 2221";
  fire(first.el(".gen-add"), "submit");
  await until(() => first.all(".gen-course-chip").length === 1, "CSE 2221 to be added");

  const again = await mountApp({ url: "https://aireethebot.github.io/ProfScout/?view=generator" });
  await until(() => again.all(".gen-course-chip").length === 1, "the saved course after reload");
  assert.match(again.el(".gen-course-chip").textContent, /CSE 2221/);
});

// Students reported being "stuck on tie-breaker": every course added redrew the
// form from the last Generate, so their times and answers went back to default.
test("adding a course keeps the times and answers already chosen", async (t) => {
  t.after(serve());
  const page = await mountApp({ url: "https://aireethebot.github.io/ProfScout/?view=generator" });
  await until(() => page.el("#gen-course") && page.el("#term").options.length, "the builder");
  page.el(".gen-bounds input").value = "10:00";
  const seats = page.all(".gen-weight input").slice(0, 4);
  seats.forEach((radio, index) => { radio.checked = index === 3; });
  fire(page.el(".gen-preferences"), "change");

  page.el("#gen-course").value = "CSE 2221";
  fire(page.el(".gen-add"), "submit");
  await until(() => page.all(".gen-course-chip").length === 1, "CSE 2221 to be added");
  assert.equal(page.el(".gen-bounds input").value, "10:00");
  assert.deepEqual(page.all(".gen-weight input").slice(0, 4).map((radio) => radio.checked), [false, false, false, true]);
});

test("an unsuffixed course can select any decimal version, including asynchronous online sections", async (t) => {
  t.after(serve());
  const page = await mountApp();
  await until(() => page.el("#term").options.length, "the term list");
  page.el("#view-schedule").click();
  page.el(".plan-generate").click();

  for (const [index, code] of ["ENGLISH 1110", "CSE 2221"].entries()) {
    page.el("#gen-course").value = code;
    fire(page.el(".gen-add"), "submit");
    await until(() => page.all(".gen-course-chip").length === index + 1, `${code} to be added`);
  }
  assert.match(page.all(".gen-course-chip")[0].textContent, /ENGLISH 1110 \(any version\)/);
  fire(page.el(".gen-preferences"), "submit");
  await until(() => page.el(".gen-result"), "a schedule with a decimal English version");
  assert.match(page.el(".gen-result").textContent, /ENGLISH 1110\.0[12]/);
  assert.match(page.el(".gen-result").textContent, /Time to be announced/);
});

/** The generator with CSE 2221 and MATH 1151 added, ready to generate. */
async function twoCourses(page) {
  await until(() => page.el("#term").options.length, "the term list");
  page.el("#view-schedule").click();
  page.el(".plan-generate").click();
  for (const [index, code] of ["CSE 2221", "MATH 1151"].entries()) {
    page.el("#gen-course").value = code;
    fire(page.el(".gen-add"), "submit");
    await until(() => page.all(".gen-course-chip").length === index + 1, `${code} to be added`);
  }
}

test("pinning a package re-ranks without reading every course again", async (t) => {
  const asked = [];
  t.after(serve({ asked }));
  const page = await mountApp();
  await twoCourses(page);

  fire(page.el(".gen-preferences"), "submit");
  await until(() => page.el(".gen-result"), "a generated schedule");
  const before = asked.length;
  assert.ok(before >= 2, "the first run read both courses");

  page.el(".gen-pin").click();
  await until(() => page.el(".gen-pin.is-pinned"), "the pinned course to be regenerated");
  assert.equal(asked.length, before, "the pin fetched sections it already had");
});

test("a course whose sections failed to load is read again on the next run", async (t) => {
  const asked = [];
  t.after(serve({ asked, failing: new Set(["MATH"]) }));
  const page = await mountApp();
  await twoCourses(page);

  fire(page.el(".gen-preferences"), "submit");
  await until(() => /error/i.test(page.el("#status").textContent) || page.el("#status").textContent.includes("503"),
    "the failed run to say so");
  assert.equal(page.el(".gen-result"), null);

  fire(page.el(".gen-preferences"), "submit");
  await until(() => page.el(".gen-result"), "the retried run to generate");
  assert.equal(asked.filter((subject) => subject === "MATH").length, 2, "the failed course was cached and never retried");
});

const pressed = (page) => ["#view-list", "#view-cal", "#view-schedule", "#view-plan"]
  .filter((id) => page.el(id).getAttribute("aria-pressed") === "true");

// ProfScout plans as well as searches, so the builder has a tab of its own rather
// than living two clicks deep inside the saved schedule.
test("the Plan tab opens the schedule builder and is the tab shown pressed", async (t) => {
  t.after(serve());
  const page = await mountApp({ query: "CSE 2221", term: TERM });
  await until(() => page.el("#results .section"), "the search");

  page.el("#view-plan").click();
  assert.match(page.el(".generator")?.textContent ?? "", /Build a conflict-free schedule/);
  assert.deepEqual(pressed(page), ["#view-plan"]);
  assert.match(page.location.search, /view=generator/);

  page.el("#view-list").click();
  assert.ok(page.el("#results .section"), "List came back to the search");
  assert.deepEqual(pressed(page), ["#view-list"]);
});

// The landing screen hides the view tabs, so it needs its own way in, and it
// must not fall back to the landing screen for having no search behind it.
test("the landing screen's Plan a schedule opens the builder with the course box focused", async (t) => {
  t.after(serve());
  const page = await mountApp();
  await until(() => page.el("#welcome").hidden === false, "the landing screen");

  page.el("#welcome-plan").click();
  assert.equal(page.el("#welcome").hidden, true, "the landing screen stayed over the builder");
  assert.ok(page.el(".generator"), "the builder never opened");
  assert.equal(page.document.activeElement?.id, "gen-course");
  assert.deepEqual(pressed(page), ["#view-plan"]);
});

test("the saved schedule's Build schedule button lands on the Plan tab", async (t) => {
  t.after(serve());
  const page = await mountApp();
  await until(() => page.el("#term").options.length, "the term list");

  page.el("#view-schedule").click();
  page.el(".plan-generate").click();
  assert.ok(page.el(".generator"));
  assert.deepEqual(pressed(page), ["#view-plan"]);
});

test("a link to the builder opens on it", async (t) => {
  t.after(serve());
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&view=generator` });
  await until(() => page.el(".generator"), "the linked builder");
  assert.deepEqual(pressed(page), ["#view-plan"]);
  assert.equal(page.el("#welcome").hidden, true);
});

// The builder's busy periods are the rail's, read from state. A Monday and
// Wednesday morning block rules out 1101 and 2002, leaving one schedule.
test("the builder keeps clear of the busy blocks in the rail", async (t) => {
  t.after(serve());
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&busy=MoWe-570-660` });
  await until(() => page.el("#term").options.length, "the term list");
  assert.equal(page.all("#f-busy-list .f-chip").length, 1, "the link's block never reached the rail");

  page.el("#view-plan").click();
  for (const [index, code] of ["CSE 2221", "MATH 1151"].entries()) {
    page.el("#gen-course").value = code;
    fire(page.el(".gen-add"), "submit");
    await until(() => page.all(".gen-course-chip").length === index + 1, `${code} to be added`);
  }
  fire(page.el(".gen-preferences"), "submit");
  await until(() => page.el(".gen-result"), "a generated schedule");

  const text = page.all(".gen-result").map((card) => card.textContent).join(" ");
  assert.match(text, / 1102 ·/);
  assert.match(text, / 2001 ·/);
  assert.doesNotMatch(text, / 1101 ·| 2002 ·/, "a section inside the busy block was scheduled");
});

// Barrett pairs lecture 5001 with labs 5002 and 5003, but Ohio State lists only
// 5002. CHEM 1210 looked like this in Spring 2027 and could not be planned.
function serveUnlistedLab(lookup) {
  const CHEM = entry("CHEM", "1210", "General Chemistry", [
    taught(5001, ["monday"], "10:00 AM", "10:55 AM", ["Lecture Person"]),
    taught(5002, ["tuesday"], "10:00 AM", "10:55 AM", ["Lab Person"]),
  ]);
  const seats = {
    term: TERM,
    sections: { 5001: [10, 40, 0], 5002: [10, 40, 0], 5003: [0, 0, 0] },
    groups: [[5001, 5002, 5003]],
  };
  return stubFetch([
    [/searchableTermsV2/, { data: { data: [{ strm: TERM, descr: "Autumn 2026" }] } }],
    [(url) => /\/classes\/search\?/.test(url) && new URL(url).searchParams.get("q") === "5003", lookup],
    [/\/classes\/search\?/, { data: { totalItems: 1, totalPages: 1, courses: [CHEM] } }],
    ["data/ratings.json", RATINGS],
    ["data/courses.json", { terms: { [TERM]: { subjects: [
      { code: "CHEM", name: "Chemistry", courses: [["1210", "General Chemistry", 5, 5]] },
    ] } } }],
    ["data/seats.json", SEATS_INDEX],
    [`data/seats-${TERM}.json`, seats],
    ["data/grades.json", { ok: false, status: 404, json: async () => null }],
  ]);
}

async function planChem() {
  const page = await mountApp({ url: "https://aireethebot.github.io/ProfScout/?view=generator" });
  await until(() => page.el("#term").options.length, "the term list");
  await until(() => page.el("#gen-course"), "the builder");
  page.el("#gen-course").value = "CHEM 1210";
  fire(page.el(".gen-add"), "submit");
  await until(() => page.all(".gen-course-chip").length === 1, "CHEM 1210 to be added");
  fire(page.el(".gen-preferences"), "submit");
  return page;
}

test("a linked lab Ohio State does not list is skipped instead of blocking the course", async (t) => {
  t.after(serveUnlistedLab({ data: { totalItems: 0, totalPages: 0, courses: [] } }));
  const page = await planChem();
  await until(() => page.el(".gen-result"), "a schedule without the unlisted lab");
  assert.equal(page.all(".gen-result").length, 1);
  assert.match(page.el(".gen-result").textContent, /5001/);
  assert.match(page.el(".gen-result").textContent, /5002/);
  assert.doesNotMatch(page.el(".gen-result").textContent, /5003/);
});

test("a linked lab whose lookup fails still stops the plan and says to try again", async (t) => {
  t.after(serveUnlistedLab({ ok: false, status: 503, json: async () => ({}) }));
  const page = await planChem();
  await until(() => /did not answer for every lab or recitation in CHEM 1210/.test(page.el("#status").textContent), "the lookup failure note");
  assert.equal(page.all(".gen-result").length, 0);
});

test("a change after generating clears the schedules it no longer describes", async (t) => {
  t.after(serve());
  const page = await mountApp();
  await twoCourses(page);
  fire(page.el(".gen-preferences"), "submit");
  await until(() => page.el(".gen-result"), "the schedules");
  page.el(".gen-bounds input").value = "09:30";
  fire(page.el(".gen-preferences"), "change");
  assert.equal(page.el(".gen-result"), null);
  assert.match(page.el(".gen-note").textContent, /Press Generate schedules to update/);
  fire(page.el(".gen-preferences"), "change");
  assert.match(page.el(".gen-note")?.textContent, /Press Generate schedules to update/, "a second change leaves it up");
});

test("limits nothing can meet are named instead of blaming full classes", async (t) => {
  t.after(serve());
  const page = await mountApp();
  await twoCourses(page);
  const [from, to] = page.all(".gen-bounds input");
  from.value = "17:00";
  to.value = "09:00";
  fire(page.el(".gen-preferences"), "submit");
  assert.match(page.el(".gen-note").textContent, /"No class before" has to be earlier/);
});

test("finishing in the background does not pull the page back to the planner", async (t) => {
  t.after(serve());
  const page = await mountApp();
  await twoCourses(page);
  fire(page.el(".gen-preferences"), "submit");
  page.el("#view-schedule").click();
  await settle();
  assert.equal(page.el(".generator"), null);
  page.el("#view-plan").click();
  assert.ok(page.el(".gen-result"), "the schedules are waiting on Plan");
});

test("a pinned course can be unpinned from its own chip", async (t) => {
  t.after(serve());
  const page = await mountApp();
  await twoCourses(page);
  fire(page.el(".gen-preferences"), "submit");
  await until(() => page.el(".gen-result"), "the schedules");
  page.el(".gen-result .gen-pin").click();
  await until(() => page.el(".gen-unpin"), "the chip's unpin button");
  page.el(".gen-unpin").click();
  assert.equal(page.el(".gen-unpin"), null);
});

test("a lecture whose lab is not linked says there is a lab to add", async (t) => {
  const lab = taught(1150, ["friday"], "1:00 PM", "1:55 PM", ["Paolo Bucci"], { component: "Laboratory" });
  const component = CSE.course.component;
  CSE.sections.push(lab);
  CSE.course.component = "Lecture";
  t.after(() => { CSE.sections.pop(); CSE.course.component = component; });
  t.after(serve());
  const page = await mountApp();
  await twoCourses(page);
  fire(page.el(".gen-preferences"), "submit");
  await until(() => page.el(".gen-result"), "the schedules");
  assert.match(page.el(".gen-result").textContent, /CSE 2221 also has Laboratory sections/);
  for (const card of page.all(".gen-result")) assert.doesNotMatch(card.textContent, /1150/);
});

test("text typed in the course box survives the schedules arriving", async (t) => {
  t.after(serve());
  const page = await mountApp();
  await twoCourses(page);
  assert.equal(page.el("#gen-course").value, "", "adding a course clears the box");
  fire(page.el(".gen-preferences"), "submit");
  page.el("#gen-course").value = "ENGL";
  await until(() => page.el(".gen-result"), "the schedules");
  assert.equal(page.el("#gen-course").value, "ENGL");
});

test("focus stays in the course box when schedules arrive while typing", async (t) => {
  t.after(serve());
  const page = await mountApp();
  await twoCourses(page);
  page.el(".gen-generate").focus();
  fire(page.el(".gen-preferences"), "submit");
  page.el("#gen-course").focus();
  page.el("#gen-course").value = "ENGL";
  await until(() => page.el(".gen-result"), "the schedules");
  assert.equal(page.document.activeElement.id, "gen-course");
});

test("a course blocked by two things names both", async (t) => {
  t.after(serve());
  const page = await mountApp({ url: `https://aireethebot.github.io/ProfScout/?term=${TERM}&view=generator&busy=Mo-600-660` });
  await twoCourses(page);
  page.all(".gen-bounds input")[1].value = "12:00";
  fire(page.el(".gen-preferences"), "submit");
  await until(() => /cannot be scheduled/.test(page.el(".gen-note").textContent), "the reason");
  const note = page.el(".gen-note").textContent;
  assert.match(note, /^CSE 2221 cannot be scheduled because none of its choices .*fits everything you set\. Some fall outside your time limits and some overlap one of your busy times\./);
});
