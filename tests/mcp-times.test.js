import test from "node:test";
import assert from "node:assert/strict";

import { parseBlock, parseTime } from "../mcp/times.mjs";

test("the times an agent is likely to type are all read", () => {
  for (const typed of ["10am", "10 AM", "10:00am", "10:00 a.m.", "10:00"]) assert.equal(parseTime(typed), 600, typed);
  assert.equal(parseTime("17:00"), 1020);
  assert.equal(parseTime("1pm"), 780);
  assert.equal(parseTime("12am"), 0);
  assert.equal(parseTime("12:30pm"), 750);
  assert.equal(parseTime(undefined), null);
});

test("a time that cannot be read is refused rather than ignored", () => {
  for (const typed of ["ten", "10", "25:00", "13pm", "9:75am", "5:00"]) assert.throws(() => parseTime(typed), Error, typed);
});

test("a busy block has to cover something", () => {
  assert.deepEqual(parseBlock({ start: "8am", end: "6pm" }), { start: 480, end: 1080 });
  assert.throws(() => parseBlock({ start: "6pm", end: "8am" }));
  assert.throws(() => parseBlock({ start: "", end: "8am" }));
});
