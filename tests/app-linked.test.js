// Lectures, recitations and labs that come together, on the real page: what is
// missing is said, and nothing the student picked goes without them asking.
// 1001 is a lecture; 1011, 1012 and 1013 each sign you up for it; 1013 brings lab 1002.

import test from "node:test";
import assert from "node:assert/strict";

import { mountApp, fire, settle, until } from "./dom.js";
import { stubFetch } from "./helpers.js";
import { HEADSHOTS, RATING_COURSES, RATINGS, SEATS_INDEX, SEATS_TERMS, entry, taught } from "./fixtures.js";

const TERM = "1268";
const KEY = "finder.schedule.v1";
const HOME = `https://aireethebot.github.io/ProfScout/?term=${TERM}`;
const GROUPS = [["1001", "1011", "1012", "1013"], ["1002", "1013"]];
const meets = (number, day, component) => taught(number, [day], "9:00 AM", "9:55 AM", ["Paolo Bucci"], { component });
const SECTIONS = [meets(1001, "monday", "Lecture"), meets(1011, "tuesday", "Recitation"), meets(1012, "wednesday", "Recitation"),
  meets(1013, "thursday", "Recitation"), meets(1002, "friday", "Laboratory"),
  meets(1003, "saturday", "Laboratory")];
const part = (number) => ({ course: entry("CSE", "2221", "Software 1", SECTIONS).course, section: SECTIONS.find((one) => one.classNumber === number) });
const item = (number, more = {}) => ({ ...part(number), term: TERM, included: [], choice: null, choices: [], ...more });
const lectureWith = (number) => item(1001, { choice: part(number), choices: [part(1011), part(1012), part(1013)] });

/** The site with these links and saved classes. `text` is what a course search lists, `lost` what a lookup by number does not. */
function site(t, { groups = GROUPS, text = null, lost = [], seats = true, items = [] } = {}) {
  t.after(stubFetch([
    [/searchableTermsV2/, { data: { data: [{ strm: TERM, descr: "Autumn 2026" }] } }],
    [/\/classes\/search/, (raw) => {
      const params = new URL(raw).searchParams;
      const byNumber = /^\d+$/.test(params.get("q") ?? "") && !params.get("subject");
      const sections = SECTIONS.filter(({ classNumber }) => (byNumber
        ? String(classNumber) === params.get("q") && !lost.includes(classNumber) : !text || text.includes(classNumber)));
      const courses = sections.length ? [entry("CSE", "2221", "Software 1", sections)] : [];
      return { data: { totalItems: courses.length, totalPages: 1, courses } };
    }],
    ["data/ratings.json", RATINGS],
    ["data/ratings-courses.json", RATING_COURSES],
    ["data/headshots.json", HEADSHOTS],
    ["data/seats.json", seats ? SEATS_INDEX : { ...SEATS_INDEX, terms: SEATS_INDEX.terms.filter(({ term }) => term !== TERM) }],
    [`data/seats-${TERM}.json`, { ...SEATS_TERMS[TERM], groups }],
    [`data/trend-${TERM}.json`, { ok: false, status: 404, json: async () => null }],
  ]));
  const before = globalThis.localStorage;
  const values = new Map([[KEY, JSON.stringify({ version: 1, items })]]);
  globalThis.localStorage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  t.after(() => { globalThis.localStorage = before; });
}

/** Each saved item as its number, what it includes and its pick. */
const saved = () => JSON.parse(globalThis.localStorage.getItem(KEY)).items
  .map((one) => [one.section.classNumber, (one.included ?? []).map((each) => each.section.classNumber), one.choice?.section.classNumber ?? null].flat());
const missing = (page) => page.all(".plan-missing").map((line) => line.textContent).join(" ");

async function onSchedule() {
  const page = await mountApp({ url: `${HOME}&view=schedule` });
  await until(() => page.el(".plan-item"), "the schedule");
  await settle();
  return page;
}
async function refresh(page) {
  page.el("#status").textContent = "";
  page.el("#view-schedule").click();
  await until(() => /refreshed|Could not|does not list/.test(page.el("#status").textContent), "the refresh");
}
async function searched() {
  const page = await mountApp({ query: "CSE 2221", term: TERM });
  await until(() => page.el(".section[data-class-number]"), "the rows");
  await settle();
  return page;
}
function save(page, number) {
  if (page.el("#view-schedule").getAttribute("aria-pressed") === "true") page.el("#view-list").click();
  page.el(`.section[data-class-number="${number}"]`).click();
  page.el("#detail-body .d-plan").click();
}

test("a lecture with no recitation is never called clear of conflicts", async (t) => {
  site(t, { items: [item(1001)] });
  const page = await onSchedule();
  assert.equal(page.el(".plan-ok").textContent, "No time conflicts between the sections shown.");
  assert.match(missing(page), /^Section 1001 also needs one of 1011, 1012, 1013, not shown here\. Press Schedule/);
  await refresh(page);
  assert.equal(missing(page), "", "asked with buttons once they load");
  assert.equal(page.all(".plan-choice-button").length, 3);
});

test("recitations Ohio State does not list are named as that", async (t) => {
  site(t, { items: [item(1001)], lost: [1011, 1012, 1013] });
  const page = await onSchedule();
  await refresh(page);
  assert.match(missing(page), /needs one of 1011, 1012, 1013.*does not list them/);
  assert.notEqual(page.el(".plan-ok").textContent, "No time conflicts.");
});

test("two sections that are not listed are spoken of as two", async (t) => {
  site(t, { items: [item(1013)], lost: [1001, 1002] });
  const page = await onSchedule();
  await refresh(page);
  assert.match(missing(page), /You also get sections 1001, 1002.*does not list them, so check their times/);
});

test("a term with no seat file promises only what is shown", async (t) => {
  site(t, { items: [lectureWith(1011)], seats: false });
  const page = await onSchedule();
  await refresh(page);
  assert.equal(page.el(".plan-ok").textContent, "No time conflicts between the sections shown.");
  assert.deepEqual(saved(), [[1001, 1011]]);
});

test("a link gone from the seat file does not take the pick or the lecture with it", async (t) => {
  site(t, { items: [lectureWith(1011), item(1012, { included: [part(1001)] })], groups: [["1002", "1013"]] });
  await refresh(await onSchedule());
  assert.deepEqual(saved(), [[1001, 1011], [1012, 1001, null]]);
});

test("a pick no longer offered is asked about, not swapped", async (t) => {
  site(t, { items: [lectureWith(1011)], groups: [["1001", "1012"]] });
  const page = await onSchedule();
  await refresh(page);
  assert.deepEqual(saved(), [[1001, null]]);
  assert.deepEqual(page.all(".plan-choice-button").map((button) => button.textContent.slice(0, 15)), ["Recitation 1012"]);
});

test("every switch from search replaces the last one and says so once", async (t) => {
  site(t, { items: [lectureWith(1011)] });
  const page = await searched();
  const before = page.el("#status").textContent;
  save(page, 1012);
  assert.deepEqual(saved(), [[1012, 1001, null]]);
  assert.equal(page.el("#status").textContent, `Switched from section 1011 to 1012. ${before}`);
  save(page, 1013);
  assert.deepEqual(saved(), [[1013, 1001, 1002, null]]);
  assert.equal(page.el("#status").textContent, `Switched from section 1012 to 1013. ${before}`);
  page.el("#detail-body .d-plan").click();
  assert.deepEqual(saved(), []);
  assert.equal(page.el("#status").textContent, before);
});

test("saving the lecture after its recitation does not offer a short list", async (t) => {
  site(t, { items: [item(1011)], text: [1001] });
  save(await searched(), 1001);
  const page = await onSchedule();
  assert.equal(page.el(".plan-needs"), null);
  await refresh(page);
  assert.deepEqual(saved(), [[1011, 1001, null]]);
});

test("adding mine back keeps a newer pick for the same lecture", async (t) => {
  site(t, { items: [lectureWith(1011)] });
  const page = await mountApp({ url: `${HOME}&plan=1012` });
  await until(() => page.el(".plan-restore"), "the bar");
  page.el(".plan-remove").click();
  page.el("#q").value = "CSE 2221";
  fire(page.el("#search"), "submit");
  await until(() => page.el('.section[data-class-number="1001"]'), "the rows");
  save(page, 1001);
  page.el("#view-schedule").click();
  await until(() => page.all(".plan-choice-button").length, "the choices");
  page.all(".plan-choice-button").find((button) => /1013/.test(button.textContent)).click();
  page.el(".plan-restore button").click();
  assert.deepEqual(saved(), [[1001, 1013], [1011, 1001, null]]);
});

test("saving another lab switches the recitation it comes with", async (t) => {
  site(t, { items: [lectureWith(1013)], groups: [...GROUPS, ["1003", "1012"]] });
  const page = await searched();
  save(page, 1003);
  await refresh(page);
  assert.equal(page.all(".plan-item").length, 1);
  assert.deepEqual(saved(), [[1003, 1012]]);
  assert.match(page.el(".plan-item").textContent, /Includes sections 1012, 1001/);
  save(page, 1002);
  assert.deepEqual(saved(), [[1002, 1013]], "and back again");
});

test("a refresh names the picked recitation when it did not load, and no other", async (t) => {
  for (const [lost, said] of [[[1011], /Ohio State does not list linked section 1011\./], [[1012], /refreshed from Ohio State/]]) {
    site(t, { items: [lectureWith(1011)], lost });
    const page = await onSchedule();
    await refresh(page);
    assert.match(page.el("#status").textContent, said);
    assert.deepEqual(saved(), [[1001, 1011]]);
  }
});

test("a refresh names the picked recitation when Ohio State does not answer", async (t) => {
  site(t, { items: [lectureWith(1011)] });
  const answer = globalThis.fetch;
  globalThis.fetch = async (url, options) => (/q=1011\b/.test(String(url))
    ? { ok: false, status: 503, json: async () => null } : answer(url, options));
  const page = await onSchedule();
  await refresh(page);
  assert.match(page.el("#status").textContent, /Could not load linked section 1011\./);
  assert.deepEqual(saved(), [[1001, 1011]]);
});

test("a choice shows every time it signs you up for, and a full one says so", async (t) => {
  site(t, { items: [item(1001)], lost: [1012] });
  const page = await onSchedule();
  await refresh(page);
  assert.match(page.el("#status").textContent, /Ohio State does not list linked section 1012\./);
  assert.deepEqual(page.all(".plan-choice-button").map((button) => button.textContent), [
    "Recitation 1011 · Tu 9:00a–9:55a", "Recitation 1013 · Th 9:00a–9:55a + Laboratory 1002 · Fr 9:00a–9:55a"]);
  page.all(".plan-choice-button")[0].click();
  assert.equal(page.el(".plan-seats").textContent, "Full · 22/22", "1011 is full though the lecture is not");
  await refresh(page);
  assert.match(page.el("#status").textContent, /refreshed/, "a recitation that was not picked is no longer mentioned");
});

const calm = async (page) => { await settle(); await settle(); return page.el(".plan-ok").textContent; };

test("a lab nothing links to the lecture is named, and the week is not called clear", async (t) => {
  site(t, { items: [item(1001)], groups: [], text: [1001, 1003] });
  const page = await onSchedule();
  assert.equal(await calm(page), "No time conflicts between the sections shown.");
  assert.match(missing(page), /^CSE 2221 also has Laboratory sections\. .*check if you need to add one\.$/);
  await refresh(page);
  assert.equal(page.all(".plan-missing").length, 1, "said once after a refresh");
});

test("a lecture on its own, or saved with its unlinked lab, is clear", async (t) => {
  for (const [items, text] of [[[item(1001)], [1001]], [[item(1001), item(1003)], [1001, 1003]]]) {
    site(t, { items, groups: [], text });
    const page = await onSchedule();
    await until(() => page.el(".plan-ok").textContent === "No time conflicts.", "the clear line");
    assert.equal(missing(page), "");
  }
});

test("a course that could not be looked up is not called clear", async (t) => {
  site(t, { items: [item(1001)], groups: [] });
  const answer = globalThis.fetch;
  globalThis.fetch = async (url, options) => (/subject=cse/.test(String(url))
    ? { ok: false, status: 503, json: async () => null } : answer(url, options));
  assert.equal(await calm(await onSchedule()), "No time conflicts between the sections shown.");
});

test("a switch is said in the class pane too, until another class is opened", async (t) => {
  site(t, { items: [lectureWith(1011)] });
  const page = await searched();
  save(page, 1012);
  assert.equal(page.el("#detail-body .d-switched").textContent, "Switched from section 1011 to 1012.");
  page.el('.section[data-class-number="1003"]').click();
  page.el('.section[data-class-number="1012"]').click();
  assert.equal(page.el("#detail-body .d-switched"), null);
});

test("opening a class from the keyboard moves into its pane, and closing goes back", async (t) => {
  site(t, {});
  const page = await searched();
  const row = page.el('.section[data-class-number="1012"]');
  fire(row, "keydown", { key: "Enter" });
  assert.equal(page.document.activeElement, page.el("#detail"));
  page.el("#detail-back").click();
  assert.ok(row.contains(page.document.activeElement));
});

test("a lab found by its own number switches the recitation, since it has one way in", async (t) => {
  site(t, { items: [lectureWith(1011)], text: [1002] });
  const page = await searched();
  save(page, 1002);
  assert.deepEqual(saved().map(([number]) => number), [1002]);
  await refresh(page);
  assert.deepEqual(saved(), [[1002, 1013]]);
});

test("a refresh that lands keeps the keyboard where it was", async (t) => {
  site(t, { items: [lectureWith(1011)] });
  const page = await onSchedule();
  for (const selector of [".plan-remove", ".plan-open"]) {
    page.el("#status").textContent = "";
    page.el("#view-schedule").click();
    page.el(selector).focus();
    await until(() => /refreshed/.test(page.el("#status").textContent), "the refresh");
    assert.equal(page.document.activeElement, page.el(selector));
  }
});

test("a workshop nothing is linked to is named beside a linked lecture", async (t) => {
  const workshop = SECTIONS.at(-1);
  const was = workshop.component;
  workshop.component = "Workshop";
  t.after(() => { workshop.component = was; });
  site(t, { items: [item(1011, { included: [part(1001)] })] });
  const page = await onSchedule();
  await until(() => missing(page), "the note");
  assert.match(missing(page), /^CSE 2221 also has Workshop sections\./, "the linked lab is not in it");
  assert.equal(page.el(".plan-ok").textContent, "No time conflicts between the sections shown.");
});

test("the old schedule comes back without a friend's lecture that a recitation was picked for", async (t) => {
  site(t, { items: [item(1003)] });
  const page = await mountApp({ url: `${HOME}&plan=1001` });
  await until(() => page.el(".plan-restore") && page.el(".plan-choice-button"), "the shared lecture");
  page.el(".plan-choice-button").click();
  page.el(".plan-restore button").click();
  assert.deepEqual(saved(), [[1003, null]]);
});

test("a refresh that has no links names nothing it never asked for", async (t) => {
  site(t, { items: [lectureWith(1011)], groups: [] });
  const page = await onSchedule();
  await refresh(page);
  assert.match(page.el("#status").textContent, /refreshed/);
});

test("a recitation saved beside its lecture does not bring up the others", async (t) => {
  site(t, { items: [item(1001), item(1011)], lost: [1013] });
  const page = await onSchedule();
  await refresh(page);
  assert.match(page.el("#status").textContent, /refreshed/);
  assert.deepEqual(saved(), [[1011, 1001, null]]);
});

test("a refresh keeps the day a phone is showing", async (t) => {
  site(t, { items: [lectureWith(1011)] });
  const page = await onSchedule();
  const day = () => page.el('.cal-day[aria-pressed="true"]').textContent;
  const monday = day();
  page.all(".cal-day")[1].click();
  const tuesday = day();
  assert.notEqual(tuesday, monday);
  await refresh(page);
  assert.equal(day(), tuesday);
});
