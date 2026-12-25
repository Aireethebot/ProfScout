import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { stubFetch } from "./helpers.js";

const checkedAt = new Date().toISOString();
const data = { version: 1, terms: { "1272": { CSE: { checkedAt, sections: {
  "6561": { catalogNumber: "2421", people: [{ name: "Jaimie L F Kelley", email: "kelley.530@osu.edu", surname: "Kelley" }] },
} } } } };
const course = { subject: "CSE", catalogNumber: "2421" };
const section = { classNumber: "6561", meetings: [{ instructors: [{ displayName: null, role: "PI" }] }] };

test("PeopleSoft importer guards and form parsing", () => {
  const output = execFileSync(process.platform === "win32" ? "python" : "python3",
    ["-m", "unittest", "discover", "-s", "tests", "-p", "fetch_instructors_test.py"], { encoding: "utf8" });
  assert.equal(output.trim(), "");
});

test("recovered assignments require the exact term, subject, catalog, class and a fresh check", async () => {
  const mod = await import("../js/instructors.js?scope-test");
  const restore = stubFetch({ "assignments.json": data });
  try { await mod.loadInstructorAssignments("assignments.json"); } finally { restore(); }
  assert.equal(mod.recoveredInstructors(course, section, "1272")[0].displayName, "Jaimie L F Kelley");
  assert.deepEqual(mod.recoveredInstructors(course, section, "1268"), []);
  assert.deepEqual(mod.recoveredInstructors({ ...course, subject: "MATH" }, section, "1272"), []);
  assert.deepEqual(mod.recoveredInstructors({ ...course, catalogNumber: "2422" }, section, "1272"), []);
  assert.deepEqual(mod.recoveredInstructors(course, { classNumber: "9999" }, "1272"), []);
  assert.deepEqual(mod.recoveredInstructors(course, section, "1272", Date.parse(checkedAt) + 301 * 86400000), []);
  assert.deepEqual(mod.recoveredCoursesFor("Kelley", "1272"), ["CSE 2421"]);
  assert.deepEqual(mod.recoveredCoursesFor("Kelley", "1268"), []);
  assert.deepEqual(mod.recoveredCoursesFor("CSE 2421", "1272"), []);
});

test("fallback fills blank PI names, preserves published names and carries provenance to every view", async () => {
  const assignments = await import("../js/instructors.js");
  const restore = stubFetch({ "data/instructors.json": data });
  try { await assignments.loadInstructorAssignments(); } finally { restore(); }
  const { withSeatInstructors } = await import("../js/seats.js");
  const { instructorsOf } = await import("../js/format.js");
  const original = [{ course, sections: [section] }];
  const filled = withSeatInstructors(original, "1272")[0].sections[0];
  assert.equal(instructorsOf(filled)[0].name, "Jaimie L F Kelley");
  assert.equal(instructorsOf(filled)[0].checkedAt, checkedAt);
  assert.match(assignments.assignmentNote(instructorsOf(filled)[0]), /surname match/);
  assert.equal(original[0].sections[0].fallbackInstructors, undefined);
  const published = { ...section, meetings: [{ instructors: [{ displayName: "Actual Published Teacher", role: "PI" }] }] };
  assert.equal(withSeatInstructors([{ course, sections: [published] }], "1272")[0].sections[0], published);
});

test("a failed assignment fetch can be retried", async () => {
  const mod = await import("../js/instructors.js?retry-test");
  let restore = stubFetch({ "assignments.json": { ok: false, status: 503 } });
  try { await assert.rejects(mod.loadInstructorAssignments("assignments.json")); } finally { restore(); }
  restore = stubFetch({ "assignments.json": data });
  try { await mod.loadInstructorAssignments("assignments.json"); } finally { restore(); }
  assert.equal(mod.recoveredInstructors(course, section, "1272").length, 1);
});

test("a surname match never joins an instructor Ohio State already names", async () => {
  const { withSeatInstructors } = await import("../js/seats.js");
  const { loadInstructorAssignments } = await import("../js/instructors.js");
  const restore = stubFetch({ "assignments.json": data });
  try { await loadInstructorAssignments("assignments.json"); } finally { restore(); }
  const named = { classNumber: "6561", meetings: [{ instructors: [{ displayName: "Dylan Briggs", role: "TA" }] }] };
  const [found] = withSeatInstructors([{ course, sections: [named, section] }], "1272");
  assert.equal(found.sections[0].fallbackInstructors, undefined);
  assert.equal(found.sections[1].fallbackInstructors[0].displayName, "Jaimie L F Kelley");
});

test("a surname match never stands in for a TA whose name Ohio State left out", async () => {
  const { withSeatInstructors } = await import("../js/seats.js");
  const { loadInstructorAssignments } = await import("../js/instructors.js");
  const restore = stubFetch({ "assignments.json": data });
  try { await loadInstructorAssignments("assignments.json"); } finally { restore(); }
  const listed = (role) => ({ classNumber: "6561", meetings: [{ instructors: [{ displayName: null, email: null, role }] }] });
  const [found] = withSeatInstructors([{ course, sections: [listed("TA"), listed("PI"), listed(null)] }], "1272");
  assert.deepEqual(found.sections.map((s) => s.fallbackInstructors?.length ?? 0), [0, 1, 1]);
});

test("a match made when Autumn is listed in spring lasts until Autumn is over", async () => {
  const source = await (await import("node:fs/promises")).readFile(new URL("../js/instructors.js", import.meta.url), "utf8");
  const days = Number(/MAX_AGE_MS = (\d+)/.exec(source)[1]);
  assert.ok(days >= (Date.parse("2026-12-15") - Date.parse("2026-03-01")) / 86400000);
});
