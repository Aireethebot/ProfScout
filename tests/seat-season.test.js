import test from "node:test";
import assert from "node:assert/strict";
import { reasonToRun, SEASONS } from "../scripts/seat-season.mjs";

// 12:17 UTC, when the workflow runs.
const on = (day) => reasonToRun(new Date(`${day}T12:17:00Z`));

test("seats refresh daily around registration and the start of a term", () => {
  for (const day of ["2026-12-23", "2026-12-31", "2027-01-01", "2027-01-25", "2027-02-23", "2027-04-21", "2027-08-24", "2027-10-19", "2027-11-20", "2028-01-12"]) {
    assert.ok(on(day), day);
  }
});

test("the rest of the year they refresh on Mondays only", () => {
  for (const day of ["2027-01-26", "2027-02-10", "2027-07-01", "2027-09-30", "2027-12-09"]) assert.equal(on(day), null, day);
  for (const day of ["2027-02-01", "2027-06-28", "2027-09-20"]) assert.equal(on(day), "the weekly run", day);
});

test("the day is Columbus's, not the runner's", () => {
  assert.equal(reasonToRun(new Date("2027-01-27T03:00:00Z")), null);
  assert.ok(reasonToRun(new Date("2027-01-26T03:00:00Z")), "still January 25 in Columbus");
});

test("no season is written backwards", () => {
  for (const [from, to] of SEASONS) assert.ok(/^\d\d-\d\d$/.test(from) && /^\d\d-\d\d$/.test(to) && from <= to);
});
