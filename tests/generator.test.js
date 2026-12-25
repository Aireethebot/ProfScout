import test from "node:test";
import assert from "node:assert/strict";

import {
  describePackage, expandCoursePackages, generateSchedules, instructionModeOf, packageKey, scoreCombination,
} from "../js/generator.js";
import { entry, taught } from "./fixtures.js";

const TERM = "1268";

function linked(rows) {
  return (number) => rows[String(number)] ?? null;
}

function providers(seats = {}, ratings = {}) {
  return {
    seatsFor: (number) => seats[String(number)] ?? null,
    ratingFor: ({ name }) => ratings[name] ?? null,
  };
}

test("linked lectures and recitations become complete deduplicated packages", () => {
  const found = entry("CSE", "2221", "Software 1", [
    taught(1001, ["monday"], "9:00 AM", "9:55 AM", ["Ada Teacher"]),
    taught(1011, ["tuesday"], "9:00 AM", "9:55 AM", ["Ada Teacher"], { component: "Recitation" }),
    taught(1012, ["tuesday"], "10:00 AM", "10:55 AM", ["Ada Teacher"], { component: "Recitation" }),
  ]);
  const result = expandCoursePackages(found, TERM, linked({
    1001: { enrolledBy: ["1011", "1012"], enrolls: [] },
    1011: { enrolls: ["1001"], enrolledBy: [] },
    1012: { enrolls: ["1001"], enrolledBy: [] },
  }));

  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.packages.map((pkg) => pkg.sections.map((section) => section.classNumber)), [
    [1001, 1011],
    [1001, 1012],
  ]);
});

test("a shared child satisfies both required parents", () => {
  const found = entry("CHEM", "1110", "Chemistry", [
    taught(2001, ["monday"], "9:00 AM", "9:55 AM", ["Ada Teacher"]),
    taught(2002, ["wednesday"], "9:00 AM", "9:55 AM", ["Ada Teacher"]),
    taught(2010, ["friday"], "9:00 AM", "9:55 AM", ["Ada Teacher"], { component: "Laboratory" }),
  ]);
  const result = expandCoursePackages(found, TERM, linked({
    2001: { enrolledBy: ["2010"], enrolls: [] },
    2002: { enrolledBy: ["2010"], enrolls: [] },
    2010: { enrolls: ["2001", "2002"], enrolledBy: [] },
  }));
  assert.equal(result.packages.length, 1);
  assert.deepEqual(result.packages[0].sections.map((section) => section.classNumber).sort(), [2001, 2002, 2010]);
});

test("missing linked sections are reported and incomplete packages are omitted", () => {
  const found = entry("CSE", "2221", "Software 1", [
    taught(1001, ["monday"], "9:00 AM", "9:55 AM", ["Ada Teacher"]),
  ]);
  const result = expandCoursePackages(found, TERM, linked({
    1001: { enrolledBy: ["1011"], enrolls: [] },
  }));
  assert.deepEqual(result.packages, []);
  assert.deepEqual(result.missing, ["1011"]);
});

test("package evidence uses the scarcest linked section and ignores thin ratings", () => {
  const found = entry("CSE", "2221", "Software 1", [
    taught(1001, ["monday"], "9:00 AM", "9:55 AM", ["Ada Teacher"]),
    taught(1011, ["tuesday"], "10:00 AM", "10:55 AM", ["Thin Teacher"], { component: "Laboratory" }),
  ]);
  const pkg = describePackage({ course: found.course, sections: found.sections }, TERM, providers(
    { 1001: { enrolled: 30, limit: 40 }, 1011: { enrolled: 19, limit: 20 } },
    { "Ada Teacher": { avgRating: 4.5, numRatings: 20 }, "Thin Teacher": { avgRating: 5, numRatings: 1 } },
  ));
  assert.equal(pkg.minSeats, 1);
  assert.equal(pkg.hasFull, false);
  assert.equal(pkg.rating, 4.5);
  assert.equal(pkg.ranges.length, 2);
});

test("instruction modes distinguish asynchronous online sections from arranged meetings", () => {
  assert.equal(instructionModeOf({ instructionMode: "Distance Learning", meetings: [] }), "distance");
  assert.equal(instructionModeOf({ instructionMode: "Hybrid Delivery", meetings: [] }), "hybrid");
  assert.equal(instructionModeOf({ instructionMode: "In Person", meetings: [] }), "inPerson");
  assert.equal(instructionModeOf({ meetings: [] }), "arranged");
});

test("a known full linked section is excluded even when another has unknown seats", () => {
  const found = entry("CSE", "2221", "Software 1", [
    taught(1001, ["monday"], "9:00 AM", "9:55 AM", ["Ada Teacher"]),
    taught(1011, ["tuesday"], "10:00 AM", "10:55 AM", ["Ada Teacher"], { component: "Laboratory" }),
  ]);
  const pkg = describePackage({ course: found.course, sections: found.sections }, TERM, providers({
    1011: { enrolled: 20, limit: 20, full: true },
  }));
  assert.equal(pkg.minSeats, null);
  assert.equal(pkg.hasFull, true);
  assert.equal(generateSchedules([{ course: found.course, packages: [pkg] }]).results.length, 0);
});

test("a registration package whose own linked meetings overlap is invalid", () => {
  const a = candidate("CSE", "2221", 1001, ["monday"], "9:00", "10:00");
  const b = candidate("CSE", "2221", 1011, ["monday"], "9:00", "10:00");
  const pkg = { ...a, sections: [...a.sections, ...b.sections], ranges: [...a.ranges, ...b.ranges] };
  assert.equal(generateSchedules([{ course: a.course, packages: [pkg] }]).results.length, 0);
});

function candidate(subject, number, classNumber, days, start, end, metrics = {}) {
  const found = entry(subject, number, subject, [taught(classNumber, days, start, end, ["Ada Teacher"])]);
  return {
    course: found.course,
    sections: found.sections,
    ranges: found.sections.flatMap((section) => section.meetings.flatMap(() => days.map((day) => ({
      day,
      start: Number(start.split(":")[0]) * 60,
      end: Number(end.split(":")[0]) * 60,
      classNumber: String(classNumber),
    })))),
    minSeats: metrics.minSeats ?? 5,
    rating: metrics.rating ?? 4,
    modes: metrics.modes ?? ["inPerson"],
  };
}

test("generation rejects course conflicts, busy periods and full packages", () => {
  const cseMorning = candidate("CSE", "2221", 1001, ["monday"], "9:00", "10:00");
  const cseLate = candidate("CSE", "2221", 1002, ["monday"], "11:00", "12:00");
  const mathConflict = candidate("MATH", "1151", 2001, ["monday"], "9:00", "10:00");
  const mathOpen = candidate("MATH", "1151", 2002, ["tuesday"], "11:00", "12:00");
  const mathFull = candidate("MATH", "1151", 2003, ["wednesday"], "11:00", "12:00", { minSeats: 0 });

  const generated = generateSchedules([
    { course: cseMorning.course, packages: [cseMorning, cseLate] },
    { course: mathOpen.course, packages: [mathConflict, mathOpen, mathFull] },
  ], { busy: [{ days: ["monday"], start: 11 * 60, end: 12 * 60 }] });

  assert.equal(generated.truncated, false);
  assert.equal(generated.results.length, 1);
  assert.deepEqual(generated.results[0].packages.map((pkg) => pkg.sections[0].classNumber).sort(), [1001, 2002]);
});

test("a course the time limits rule out says the latest start it has", () => {
  const eight = candidate("STAT", "3470", 3001, ["monday"], "8:00", "9:00");
  const nine = candidate("STAT", "3470", 3002, ["monday"], "9:00", "10:00");
  const generated = generateSchedules([{ key: "STAT 3470", label: "STAT 3470", course: eight.course, packages: [eight, nine] }],
    { earliest: 10 * 60 });
  const blocked = generated.diagnostics.blockedGroups[0];
  assert.equal(blocked.removed.time, 2);
  assert.equal(blocked.latestStart, 9 * 60, "the 9:00 choice is the latest start");
  assert.equal(blocked.earliest, 10 * 60);
});

test("earliest and latest bounds apply to every linked meeting", () => {
  const early = candidate("CSE", "2221", 1001, ["monday"], "8:00", "9:00");
  const middle = candidate("CSE", "2221", 1002, ["monday"], "10:00", "11:00");
  const late = candidate("CSE", "2221", 1003, ["monday"], "5:00", "6:00");
  // The helper uses hour values directly; replace the afternoon ranges to keep
  // the fixture terse without teaching it am/pm parsing.
  late.ranges = [{ day: "monday", start: 17 * 60, end: 18 * 60, classNumber: "1003" }];
  const generated = generateSchedules([
    { course: middle.course, packages: [early, middle, late] },
  ], { earliest: 9 * 60, latest: 17 * 60 });
  assert.deepEqual(generated.results.map((result) => result.packages[0].sections[0].classNumber), [1002]);
});

test("ranking rewards seats, instructor ratings and compact schedules", () => {
  const strong = [
    candidate("CSE", "2221", 1001, ["monday"], "10:00", "11:00", { minSeats: 10, rating: 4.5, gpa: 3.7 }),
    candidate("MATH", "1151", 2001, ["monday"], "11:00", "12:00", { minSeats: 8, rating: 4.2, gpa: 3.5 }),
  ];
  const weak = [
    candidate("CSE", "2221", 1002, ["monday"], "8:00", "9:00", { minSeats: 1, rating: 2.5, gpa: 2.2 }),
    candidate("MATH", "1151", 2002, ["friday"], "4:00", "5:00", { minSeats: 1, rating: 2.8, gpa: 2.4 }),
  ];
  assert.ok(scoreCombination(strong).score > scoreCombination(weak).score);
  assert.equal(scoreCombination(strong).metrics.days, 1);
  assert.equal(scoreCombination(strong).metrics.gaps, 0);
});

test("instruction-mode filters and pins constrain complete packages", () => {
  const inPerson = candidate("CSE", "2221", 1001, ["monday"], "10:00", "11:00");
  const distance = candidate("CSE", "2221", 1002, [], "10:00", "11:00", { modes: ["distance"] });
  const group = { key: "CSE 2221", course: inPerson.course, packages: [inPerson, distance] };

  assert.deepEqual(generateSchedules([group], { allowedModes: ["distance"] }).results
    .map((result) => result.packages[0].sections[0].classNumber), [1002]);
  assert.deepEqual(generateSchedules([group], { pins: { "CSE 2221": packageKey(inPerson.sections) } }).results
    .map((result) => result.packages[0].sections[0].classNumber), [1001]);
});

test("empty results explain blocking constraints and course conflicts", () => {
  const full = candidate("CSE", "2221", 1001, ["monday"], "10:00", "11:00", { minSeats: 0 });
  const blocked = generateSchedules([{ key: "CSE 2221", label: "CSE 2221", packages: [full] }]);
  assert.equal(blocked.diagnostics.blockedGroups[0].removed.full, 1);

  const cse = candidate("CSE", "2221", 1002, ["monday"], "10:00", "11:00");
  const math = candidate("MATH", "1151", 2001, ["monday"], "10:00", "11:00");
  cse.desiredLabel = "CSE 2221";
  math.desiredLabel = "MATH 1151";
  const conflict = generateSchedules([
    { key: "CSE 2221", packages: [cse] },
    { key: "MATH 1151", packages: [math] },
  ]);
  assert.deepEqual(conflict.diagnostics.conflicts[0], {
    a: "CSE 2221", b: "MATH 1151", count: 1, days: ["monday"],
  });
});

test("three courses that only clash together do not blame two that fit", () => {
  // Each has the same two hours to choose from, so any two fit and three cannot.
  const groups = ["CSE", "MATH", "STAT"].map((subject, i) => ({ key: `${subject} 1000`, label: `${subject} 1000`,
    packages: [9, 10].map((hour, n) => candidate(subject, "1000", i * 10 + n, ["monday"], `${hour}:00`, `${hour + 1}:00`)) }));
  const { diagnostics } = generateSchedules(groups);
  assert.deepEqual(diagnostics.conflicts, []);
  assert.deepEqual(diagnostics.without, ["CSE 1000", "MATH 1000", "STAT 1000"]);
});

test("ranked results prefer alternatives that change more than one course", () => {
  const groups = ["CSE", "MATH", "STAT"].map((subject, groupIndex) => ({
    key: `${subject} 1000`,
    packages: [0, 1].map((variant) => candidate(
      subject, "1000", groupIndex * 10 + variant,
      [groupIndex === 0 ? "monday" : groupIndex === 1 ? "tuesday" : "wednesday"],
      `${9 + variant}:00`, `${10 + variant}:00`, { minSeats: 10 - variant },
    )),
  }));
  const generated = generateSchedules(groups, { maxResults: 2 });
  const changed = generated.results[0].packages.filter((pkg, index) =>
    packageKey(pkg.sections) !== packageKey(generated.results[1].packages[index].sections)).length;
  assert.ok(changed >= 2);
});

test("generation reports when its work budget truncates the search", () => {
  const groups = ["CSE", "MATH", "STAT"].map((subject, i) => ({
    course: { subject, catalogNumber: "1000" },
    packages: [0, 1, 2].map((n) => candidate(subject, "1000", i * 10 + n, ["monday"], `${8 + n}:00`, `${9 + n}:00`)),
  }));
  const generated = generateSchedules(groups, { maxVisited: 2 });
  assert.equal(generated.truncated, true);
});

test("classes in different halves of the term can share a time", () => {
  const first = candidate("BUSFIN", "7250", 1, ["monday"], "16:00", "18:00");
  const second = candidate("BUSFIN", "7252", 2, ["monday"], "16:00", "18:00");
  const groups = [{ key: "a", packages: [first] }, { key: "b", packages: [second] }];
  assert.equal(generateSchedules(groups).results.length, 0);
  first.ranges = first.ranges.map((range) => ({ ...range, from: "2027-01-11", to: "2027-02-26" }));
  second.ranges = second.ranges.map((range) => ({ ...range, from: "2027-03-03", to: "2027-04-26" }));
  assert.equal(generateSchedules(groups).results.length, 1);
});

test("a pinned choice is blocked for its own reason, not for being pinned", () => {
  const early = candidate("CSE", "2221", 1, ["monday"], "9:00", "10:00");
  const late = candidate("CSE", "2221", 2, ["monday"], "15:00", "16:00");
  const run = (pin) => generateSchedules([{ key: "CSE 2221", packages: [early, late] }],
    { earliest: 12 * 60, pins: { "CSE 2221": pin } }).diagnostics.blockedGroups[0];
  assert.equal(run("1").pinned, true);
  assert.equal(run("1").removed.time, 1);
  assert.equal(run("1").removed.pin, 0);
  assert.equal(run("999").removed.pin, 2);
});

test("a search too big to finish still finds the best choice of every course", () => {
  // Six courses, a day each, worst choice first: in order, the first courses
  // never got past their 8 AM sections.
  const days = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const groups = days.map((day, i) => ({ key: day, packages: Array.from({ length: 12 }, (_, n) =>
    candidate("X", String(i), i * 100 + n, [day], `${8 + n}:00`, `${9 + n}:00`)) }));
  const found = generateSchedules(groups, { maxVisited: 5000, latest: null,
    weights: { seats: 0, rating: 0, lateStart: 3, earlyEnd: 0, compactGaps: 0 } });
  assert.equal(found.truncated, true);
  // 6 PM is as late as a start can score.
  assert.ok(found.results[0].metrics.averageStart >= 18 * 60);
  assert.equal(new Set(found.results.map((result) => result.key)).size, found.results.length);
});

test("a lab Barrett links to nothing is never offered as the whole course", () => {
  const found = entry("ECE", "2060", "Digital Logic", [
    taught(1001, ["monday"], "9:00 AM", "9:55 AM", ["Ada Teacher"]),
    taught(1011, ["tuesday"], "9:00 AM", "9:55 AM", ["Ada Teacher"], { component: "Laboratory" }),
  ]);
  found.course.component = "Lecture";
  const { packages } = expandCoursePackages(found, TERM, linked({}));
  assert.deepEqual(packages.map((pkg) => pkg.sections.map((section) => section.classNumber)), [[1001]]);
  assert.deepEqual(packages[0].alsoOffers, ["Laboratory"], "the lab the lecture may need is named");
});

test("a lab is not offered alone when its course's lecture cannot be completed", () => {
  const found = entry("ECE", "2060", "Digital Logic", [
    taught(1001, ["monday"], "9:00 AM", "9:55 AM", ["Ada Teacher"]),
    taught(1011, ["tuesday"], "9:00 AM", "9:55 AM", ["Ada Teacher"], { component: "Laboratory" }),
  ]);
  found.course.component = "Lecture";
  const { packages, missing } = expandCoursePackages(found, TERM, linked({ 1001: { enrolledBy: ["1099"], enrolls: [] } }));
  assert.deepEqual(packages, []);
  assert.deepEqual(missing, ["1099"]);
});

test("a complete package names nothing more to add", () => {
  const found = entry("CSE", "2221", "Software 1", [
    taught(1001, ["monday"], "9:00 AM", "9:55 AM", ["Ada Teacher"]),
    taught(1011, ["tuesday"], "9:00 AM", "9:55 AM", ["Ada Teacher"], { component: "Recitation" }),
  ]);
  found.course.component = "Lecture";
  const { packages } = expandCoursePackages(found, TERM, linked({
    1001: { enrolledBy: ["1011"], enrolls: [] }, 1011: { enrolls: ["1001"], enrolledBy: [] },
  }));
  assert.equal(packages.length, 1);
  assert.deepEqual(packages[0].alsoOffers, []);
});

test("an unlinked lab of a lab course still names the lectures it leaves out", () => {
  const found = entry("ACCTMIS", "2200", "Accounting", [
    taught(1001, ["monday"], "9:00 AM", "9:55 AM", ["Ada Teacher"]),
    taught(1011, ["tuesday"], "9:00 AM", "9:55 AM", ["Ada Teacher"], { component: "Laboratory" }),
    taught(1012, ["friday"], "9:00 AM", "9:55 AM", ["Ada Teacher"], { component: "Laboratory" }),
  ]);
  found.course.component = "Laboratory";
  const { packages } = expandCoursePackages(found, TERM, linked({
    1001: { enrolledBy: ["1011"], enrolls: [] }, 1011: { enrolls: ["1001"], enrolledBy: [] },
  }));
  const alone = packages.find((pkg) => pkg.sections.length === 1);
  assert.equal(alone.sections[0].classNumber, 1012);
  assert.deepEqual(alone.alsoOffers, ["Lecture"]);
  assert.deepEqual(packages.find((pkg) => pkg.sections.length === 2).alsoOffers, []);
});

test("a course whose matched choices are full names the sections it could not match", () => {
  const found = entry("ECE", "3047", "Devices", [
    taught(1001, ["monday"], "9:00 AM", "9:55 AM", ["Ada Teacher"]),
    taught(1011, ["tuesday"], "9:00 AM", "9:55 AM", ["Ada Teacher"], { component: "Laboratory" }),
    taught(1012, ["friday"], "9:00 AM", "9:55 AM", ["Ada Teacher"], { component: "Laboratory" }),
  ]);
  found.course.component = "Lecture";
  const expanded = expandCoursePackages(found, TERM, linked({
    1001: { enrolledBy: ["1011"], enrolls: [] }, 1011: { enrolls: ["1001"], enrolledBy: [] },
  }));
  assert.deepEqual(expanded.unmatched, ["Laboratory"]);
  const packages = expanded.packages.map((pkg) => describePackage(pkg, TERM, providers({ 1001: { enrolled: 30, limit: 40 }, 1011: { enrolled: 12, limit: 12, full: true } })));
  const { diagnostics } = generateSchedules([{ key: "ECE 3047", packages, unmatched: expanded.unmatched }]);
  assert.deepEqual(diagnostics.blockedGroups[0].unmatched, ["Laboratory"]);
});

test("a lecture with no recitation is offered in a course listed under its recitation", () => {
  const found = entry("HISTART", "2001", "Western Art", [
    taught(1001, ["monday"], "9:00 AM", "9:55 AM", ["Ada Teacher"]),
    taught(1002, ["tuesday"], "9:00 AM", "9:55 AM", ["Ada Teacher"]),
    taught(1021, ["friday"], "9:00 AM", "9:55 AM", ["Ada Teacher"], { component: "Recitation" }),
  ]);
  found.course.component = "Recitation";
  const { packages } = expandCoursePackages(found, TERM, linked({
    1001: { enrolledBy: ["1021"], enrolls: [] }, 1021: { enrolls: ["1001"], enrolledBy: [] },
  }));
  const alone = packages.find((pkg) => pkg.sections.length === 1);
  assert.equal(alone?.sections[0].classNumber, 1002);
  assert.deepEqual(alone.alsoOffers, ["Recitation"], "with a note, in case it needs one");
});

test("a choice says when other labs of its course could not be matched up", () => {
  const found = entry("ECE", "3047", "Devices", [
    taught(1001, ["monday"], "9:00 AM", "9:55 AM", ["Ada Teacher"]),
    taught(1011, ["tuesday"], "9:00 AM", "9:55 AM", ["Ada Teacher"], { component: "Laboratory" }),
    taught(1012, ["friday"], "9:00 AM", "9:55 AM", ["Ada Teacher"], { component: "Laboratory" }),
  ]);
  found.course.component = "Lecture";
  const { packages } = expandCoursePackages(found, TERM, linked({
    1001: { enrolledBy: ["1011"], enrolls: [] }, 1011: { enrolls: ["1001"], enrolledBy: [] },
  }));
  assert.equal(packages.length, 1);
  assert.deepEqual(packages[0].leftOut, ["Laboratory"]);
});

test("classes that never share a week leave no gap between them", () => {
  const half = (number, start, end, from, to) => ({ ranges: [{ day: "monday", start, end, from, to, classNumber: number }], minSeats: 5, rating: null });
  const first = half("1", 480, 540, "2027-01-11", "2027-02-26");
  const second = half("2", 900, 960, "2027-03-01", "2027-04-26");
  const whole = half("3", 600, 660, null, null);
  const gaps = (...packages) => scoreCombination(packages).metrics.gaps;
  assert.equal(gaps(first, second), 0);
  assert.equal(gaps(first, second, whole), 240, "the worst week: 11 to 3 in the second half");
  assert.equal(gaps(first, whole), 60);
  const late = half("4", 780, 840, null, null);
  const middle = half("5", 660, 720, "2027-01-11", "2027-02-26");
  assert.equal(gaps(whole, late, middle), 120, "the second half, once the middle one has ended");
});

test("tied schedules are ranked in key order without sorting the list again each time", (t) => {
  // Every choice scores the same, which is what froze the page.
  const course = (number, base) => {
    const packages = Array.from({ length: 30 }, (_, i) => ({ ...candidate("CSE", number, base + i, ["monday"], "9:00", "10:00"), ranges: [] }));
    return { key: `CSE ${number}`, label: `CSE ${number}`, course: packages[0].course, packages };
  };
  const compare = String.prototype.localeCompare;
  let compared = 0;
  t.after(() => { String.prototype.localeCompare = compare; });
  String.prototype.localeCompare = function counted(...args) { compared += 1; return compare.apply(this, args); };
  const { results, visited } = generateSchedules([course("1000", 1000), course("2000", 2000), course("3000", 3000)], { maxResults: 5 });
  String.prototype.localeCompare = compare;
  assert.equal(visited, 30 + 900 + 27000);
  assert.deepEqual(results.map((result) => result.key),
    ["1000|2000|3000", "1000|2001|3001", "1000|2000|3001", "1000|2000|3002", "1000|2000|3003"]);
  assert.ok(compared < 27000 * 8, `${compared} comparisons for 27000 schedules`);
});
