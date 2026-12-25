import test from "node:test";
import assert from "node:assert/strict";

import {
  SCHEDULE_STORAGE_KEY, addScheduleItem, formatPlan, isScheduled, loadSchedule,
  parsePlan, removeScheduleItem, saveSchedule, scheduleConflicts, scheduleEntries,
  mergeScheduleItem, savedWith, shareIds, switchesFrom,
} from "../js/schedule.js";
import { loadSeats } from "../js/seats.js";
import { entry, meeting, taught } from "./fixtures.js";
import { stubFetch } from "./helpers.js";

const TERM = "1268";
const MWF = ["monday", "wednesday", "friday"];

function item(subject, number, classNumber, days, start, end) {
  const found = entry(subject, number, `${subject} course`, [taught(classNumber, days, start, end, ["Ada Teacher"])]);
  return { term: TERM, course: found.course, section: found.sections[0] };
}

test("a schedule adds one copy of a section and removes it by term", () => {
  const first = item("CSE", "2221", 1001, MWF, "9:00 AM", "9:55 AM");
  const updated = { ...first, course: { ...first.course, title: "Fresh title" } };
  let schedule = addScheduleItem([], first);
  schedule = addScheduleItem(schedule, updated);
  assert.equal(schedule.length, 1);
  assert.equal(schedule[0].course.title, "Fresh title");
  assert.equal(isScheduled(schedule, TERM, 1001), true);
  assert.deepEqual(removeScheduleItem(schedule, TERM, 1001), []);
});

test("plan links accept unique class numbers only and stay bounded", () => {
  assert.equal(formatPlan([1001, "1001", "nope", 1002]), "1001,1002");
  assert.deepEqual(parsePlan("1001,nope,1002,1001"), ["1001", "1002"]);
  assert.equal(parsePlan(Array.from({ length: 30 }, (_, i) => 1000 + i).join(",")).length, 24);
});

test("storage round trips valid items and survives unavailable storage", () => {
  const memory = new Map();
  const storage = { getItem: (key) => memory.get(key), setItem: (key, value) => memory.set(key, value) };
  const schedule = [item("CSE", "2221", 1001, MWF, "9:00 AM", "9:55 AM")];
  assert.equal(saveSchedule(schedule, storage), true);
  assert.ok(memory.has(SCHEDULE_STORAGE_KEY));
  assert.deepEqual(loadSchedule(storage), schedule);
  assert.deepEqual(loadSchedule({ getItem: () => "broken json" }), []);
  assert.equal(saveSchedule(schedule, { setItem: () => { throw new Error("blocked"); } }), false);
});

test("conflicts inspect every meeting and do not flag adjacent classes", () => {
  const a = item("CSE", "2221", 1001, ["tuesday"], "9:00 AM", "10:00 AM");
  a.section.meetings.push(meeting(["thursday"], "2:00 PM", "3:00 PM"));
  const b = item("MATH", "1151", 2001, ["thursday"], "2:30 PM", "3:30 PM");
  const adjacent = item("STAT", "3201", 3001, ["tuesday"], "10:00 AM", "11:00 AM");
  assert.deepEqual(scheduleConflicts([a, b, adjacent]).map((c) => c.days), [["thursday"]]);
});

test("the days of a conflict are in week order", () => {
  const a = item("CSE", "2221", 1001, MWF, "9:00 AM", "9:55 AM");
  const b = item("MATH", "1151", 2001, MWF, "9:30 AM", "10:25 AM");
  // Ohio State can list Wednesday's meeting first.
  a.section.meetings = [meeting(["wednesday"], "9:00 AM", "9:55 AM"), meeting(["monday"], "9:00 AM", "9:55 AM")];
  assert.deepEqual(scheduleConflicts([a, b])[0].days, ["monday", "wednesday"]);
});

test("the same clock time in different terms is not a conflict", () => {
  const a = item("CSE", "2221", 1001, MWF, "9:00 AM", "9:55 AM");
  const b = { ...item("MATH", "1151", 2001, MWF, "9:00 AM", "9:55 AM"), term: "1272" };
  assert.deepEqual(scheduleConflicts([a, b]), []);
});

test("scheduled sections regroup into the calendar's entry shape", () => {
  const items = [
    item("CSE", "2221", 1001, MWF, "9:00 AM", "9:55 AM"),
    item("CSE", "2221", 1002, MWF, "10:20 AM", "11:15 AM"),
    item("MATH", "1151", 2001, MWF, "1:00 PM", "1:55 PM"),
  ];
  assert.deepEqual(scheduleEntries(items, TERM).map((found) => found.sections.length), [2, 1]);
});

test("a linked section rides on the calendar without becoming another selection", () => {
  const lab = item("CSE", "2221", 1011, ["tuesday"], "10:20 AM", "11:15 AM");
  const lecture = item("CSE", "2221", 1001, MWF, "9:00 AM", "9:55 AM");
  lab.included = [{ course: lecture.course, section: lecture.section }];
  const entries = scheduleEntries([lab], TERM);
  assert.equal(entries[0].sections.length, 2);
  assert.deepEqual(entries[0].sections.map((found) => found.classNumber), [1011, 1001]);
});

test("a chosen linked alternative rides on the calendar too", () => {
  const lecture = item("CSE", "2221", 1001, MWF, "9:00 AM", "9:55 AM");
  const lab = item("CSE", "2221", 1011, ["tuesday"], "10:20 AM", "11:15 AM");
  lecture.choices = [{ course: lab.course, section: lab.section }];
  lecture.choice = lecture.choices[0];
  assert.deepEqual(scheduleEntries([lecture], TERM)[0].sections.map((found) => found.classNumber), [1001, 1011]);
});

test("sections that share a lecture, or run in different halves of the term, do not clash", () => {
  const part = (classNumber, extra = {}) => ({ course: { subject: "MATH", catalogNumber: "1151" }, section: { classNumber, ...extra,
    meetings: [{ monday: true, startTime: "9:00 am", endTime: "9:55 am" }] } });
  const lecture = { term: "1272", ...part("1") };
  const recitation = { term: "1272", ...part("2"), included: [part("1")] };
  recitation.section.meetings = [{ tuesday: true, startTime: "9:00 am", endTime: "9:55 am" }];
  assert.deepEqual(scheduleConflicts([lecture, recitation]), []);
  assert.deepEqual(mergeScheduleItem([lecture], recitation), [recitation], "the recitation brings its lecture");
  const picked = { ...lecture, choice: { course: lecture.course, section: { classNumber: "9999", meetings: [] } } };
  assert.deepEqual(mergeScheduleItem([picked], recitation), [picked, recitation], "unless another recitation was picked for it");
  assert.equal(savedWith([recitation, picked], recitation.term, lecture.section.classNumber), picked, "a section's own item comes before one that brings it");
  assert.equal(savedWith([recitation], "1272", "1"), recitation);
  assert.deepEqual(shareIds([{ ...lecture, choice: part("2") }], "1272"), ["2"]);

  const first = { term: "1272", ...part("3", { startDate: "2027-01-11", endDate: "2027-02-26" }) };
  const second = { term: "1272", ...part("4", { startDate: "2027-03-03", endDate: "2027-04-26" }) };
  assert.deepEqual(scheduleConflicts([first, second]), []);
  assert.equal(scheduleConflicts([first, lecture]).length, 1);
});

test("a browser that blocks storage outright still gets an empty schedule and the auto theme", async (t) => {
  const { savedTheme } = await import("../js/theme.js");
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  // Not a storage that fails to read: merely touching the property throws.
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new Error("Access is denied"); } });
  t.after(() => { if (before) Object.defineProperty(globalThis, "localStorage", before); else delete globalThis.localStorage; });
  assert.deepEqual(loadSchedule(), []);
  assert.equal(saveSchedule([]), false);
  assert.equal(savedTheme(), "auto");
});

test("only two ways into one lecture that nobody holds together are a switch", async (t) => {
  const term = "1282";
  const way = (classNumber, component = "Recitation", catalogNumber = "1250") => ({
    term, course: { subject: "PHYSICS", catalogNumber }, section: { classNumber, component, meetings: [] },
  });
  assert.equal(switchesFrom(way("21"), way("22")), false, "nothing is known before the seat file loads");
  t.after(stubFetch([
    ["data/seats.json", { terms: [{ term, file: "seats-1282.json" }] }],
    ["data/seats-1282.json", {
      sections: { 10: [40, 60, 0], 21: [20, 30, 0], 22: [20, 30, 0], 50: [8, 30, 0], 51: [8, 30, 0], 52: [8, 30, 0] },
      // 21 and 22 each bring a lab of their own, 11 and 12.
      groups: [["10", "21", "22"], ["11", "21"], ["12", "22"], ["30", "31"], ["50", "51", "52"]],
    }],
  ]));
  await loadSeats(term);
  assert.equal(switchesFrom(way("21"), way("22")), true);
  assert.equal(switchesFrom({ ...way("11", "Laboratory"), choice: way("21"), choices: [] }, way("22")), true, "a lab goes with its only way in");
  assert.equal(switchesFrom({ ...way("10", "Lecture"), choice: null, choices: [way("21"), way("22")] }, way("22")), false);
  assert.equal(switchesFrom(way("21"), way("31")), false, "another lecture");
  assert.equal(switchesFrom(way("21"), way("22", "Laboratory")), false, "a lab beside a recitation");
  assert.equal(switchesFrom(way("21"), way("22", "Recitation", "1260")), false, "another course");
  assert.equal(switchesFrom({ ...way("21"), term: "1284" }, way("22")), false, "another term");
  assert.equal(switchesFrom(way("51"), way("52")), false, "the same 8 students are in both");
});

test("a lecture that overlaps the lab it comes with is a conflict", () => {
  const lab = item("ANATOMY", "6512", 1462, ["monday"], "9:30 AM", "11:00 AM");
  const lecture = { ...item("ANATOMY", "6512", 1461, MWF, "9:00 AM", "9:55 AM"), included: [lab] };
  assert.deepEqual(scheduleConflicts([lecture]).map(({ days, sections }) => [days, sections]), [[["monday"], ["1461", "1462"]]]);
});
