import test from "node:test";
import assert from "node:assert/strict";

import { stubFetch, stubFetchFailingOnce } from "./helpers.js";

const INDEX = {
  built: "2026-08-18",
  terms: {
    1268: {
      subjects: [
        { code: "MATH", name: "Mathematics", courses: [["1151", "Calculus I", 5, 5], ["1172", "Engineering Calculus", 5, 5]] },
        { code: "CSE", name: "Computer Science and Engineering", courses: [
          ["2221", "Software I", 4, 4],
          ["2421", "Systems I: Low-Level Programming", 4, 4],
          ["2431", "Systems II: Operating Systems", 3, 3],
        ] },
        { code: "ENGLISH", name: "English", courses: [
          ["1110.01", "First-Year English Composition", 3, 3],
          ["1110.02", "First-Year English Composition", 3, 3],
        ] },
        // 15 subjects upstream have no name of their own.
        { code: "CYBRSEC", name: "CYBRSEC", courses: [] },
        { code: "NONAME", courses: [] },
      ],
    },
    1262: { subjects: [{ code: "CSE", name: "Computer Science and Engineering", courses: [] }] },
  },
};

const courses = await (async () => {
  const mod = await import("../js/courses.js");
  const restore = stubFetch({ "courses.json": INDEX });
  try {
    await mod.loadCourses("courses.json");
  } finally {
    restore();
  }
  return mod;
})();

test("regression #79: a failed loadCourses is not cached, so the next call retries", async () => {
  const fresh = await import("../js/courses.js?blip");
  const restore = stubFetchFailingOnce({ "courses.json": INDEX });
  try {
    await assert.rejects(() => fresh.loadCourses("courses.json"), TypeError);
    // Cached, the rejection would come back here instead of the index.
    assert.ok((await fresh.loadCourses("courses.json"))?.terms, "the failed load was cached");
    // Recovering must not cost the caching: the stub throws on any other route.
    await fresh.loadCourses("never-fetched.json");
  } finally {
    restore();
  }
});

test("subjectsFor sorts by code and is scoped to one term", () => {
  assert.deepEqual(courses.subjectsFor("1268").map((s) => s.code), ["CSE", "CYBRSEC", "ENGLISH", "MATH", "NONAME"]);
  assert.deepEqual(courses.subjectsFor(1262).map((s) => s.code), ["CSE"]);
  assert.deepEqual(courses.subjectsFor("9999"), []);
});

test("subjectsFor does not reorder the stored index", () => {
  courses.subjectsFor("1268");
  assert.equal(INDEX.terms[1268].subjects[0].code, "MATH");
});

test("coursesFor unpacks the compact course tuples", () => {
  assert.deepEqual(courses.coursesFor("1268", "MATH"), [
    { number: "1151", title: "Calculus I", min: 5, max: 5 },
    { number: "1172", title: "Engineering Calculus", min: 5, max: 5 },
  ]);
});

test("coursesFor accepts a lowercase code and is empty for an unknown one", () => {
  assert.equal(courses.coursesFor("1268", "cse").length, 3);
  assert.deepEqual(courses.coursesFor("1268", "NOPE"), []);
  assert.deepEqual(courses.coursesFor("1268", null), []);
  assert.deepEqual(courses.coursesFor("1268", "CYBRSEC"), []);
});

test("course suggestions find partial numbers and title words", () => {
  assert.deepEqual(courses.courseSuggestions("1268", "CSE 24").map((item) => item.code), [
    "CSE 2421", "CSE 2431",
  ]);
  assert.equal(courses.courseSuggestions("1268", "systems")[0].code, "CSE 2421");
  assert.match(courses.courseSuggestions("1268", "CSE 2421")[0].title, /Systems I/);
});

test("an absent base number offers an explicit decimal family and its variants", () => {
  const found = courses.courseSuggestions("1268", "ENGLISH 1110");
  assert.deepEqual(found.map((item) => item.code), ["ENGLISH 1110", "ENGLISH 1110.01", "ENGLISH 1110.02"]);
  assert.deepEqual(found[0].codes, ["ENGLISH 1110.01", "ENGLISH 1110.02"]);
  assert.equal(found[0].family, true);
});

test("the planner reads sys 2 as Systems II, as it does calc 2 as Calculus II", () => {
  assert.equal(courses.courseSuggestions("1268", "sys 2")[0]?.code, "CSE 2431");
});
