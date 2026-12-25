import { test } from "node:test";
import assert from "node:assert/strict";
import { winners, sortRows, isClosed } from "../js/compare.js";

const rows = [
  { name: "Full but easy", open: 0, full: true, gpa: 3.08, rating: 4.5, ratingCount: 20, difficulty: 2, again: 90, sections: 2 },
  { name: "Open", open: 25, gpa: 2.44, rating: 3.0, ratingCount: 149, difficulty: 3.5, again: 60, sections: 1 },
  { name: "Open, no grades", open: 3, gpa: null, rating: 3.2, ratingCount: 5, difficulty: 3, again: 70, sections: 1 },
];

test("an instructor with no open seats can't be best while others have seats", () => {
  assert.equal(isClosed(rows[0], rows), true);
  const best = winners(rows);
  assert.equal(best.gpa, undefined, "only one open instructor has a GPA, so nobody wins it");
  assert.equal(best.rating, 3.2);
  assert.equal("open" in best, false, "more empty seats is not a better professor");
});

test("when every section is full, nobody is marked closed", () => {
  const allFull = rows.map((r) => ({ ...r, open: 0 }));
  assert.equal(isClosed(allFull[0], allFull), false);
  assert.equal(winners(allFull).gpa, 3.08);
});

test("sorting puts the best first, then unknowns, then anyone full", () => {
  assert.deepEqual(sortRows(rows, "gpa").map((r) => r.name), ["Open", "Open, no grades", "Full but easy"]);
  assert.deepEqual(sortRows(rows, "difficulty").map((r) => r.name), ["Open, no grades", "Open", "Full but easy"]);
  const allFull = rows.map((r) => ({ ...r, open: 0, full: true }));
  const unsure = rows.map((r) => ({ ...r, full: false }));
  assert.equal(sortRows(unsure, "gpa")[0].name, "Full but easy", "a section with unknown seats may be open");
  assert.equal(sortRows(allFull, "gpa")[0].name, "Full but easy", "all full is an ordinary sort");
  assert.deepEqual(sortRows(rows, "open").map((r) => r.name), ["Open", "Open, no grades", "Full but easy"]);
});

test("a team of instructors never wears its first member's numbers", async () => {
  const { stubFetch } = await import("./helpers.js");
  const ratings = await import("../js/ratings.js");
  const restore = stubFetch({ "ratings.json": { professors: [
    { legacyId: 1, firstName: "Andrew", lastName: "Heckler", avgRating: 3.9, numRatings: 40 },
  ] } });
  try { await ratings.loadRatings("ratings.json"); } finally { restore(); }
  const { compareRows } = await import("../js/compare.js");
  const andrew = { name: "Andrew Heckler" };
  const rows = compareRows([
    { key: "Andrew Heckler", people: [andrew], sections: [] },
    { key: "Andrew Heckler & Chris Hirata", people: [andrew, { name: "Chris Hirata" }], sections: [] },
  ], { subject: "PHYSICS", catalogNumber: "1250" }, "1272");
  assert.equal(rows[0].rating, 3.9);
  assert.equal(rows[1].rating, null);
  assert.equal(rows[1].gpa, null);
});

test("someone with unknown seats is not called full", () => {
  const unsure = { ...rows[0], full: false };
  assert.equal(isClosed(unsure, [unsure, rows[1]]), false);
  assert.equal(winners([unsure, rows[1]]).gpa, 3.08);
});
