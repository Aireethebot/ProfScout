// A schedule puts several courses on one grid, and an instructor's name alone
// doesn't say which class a block is. With more than one course the block
// leads with the course code; with one course it would only repeat itself.
import test from "node:test";
import assert from "node:assert/strict";

import { renderCalendar } from "../js/calendar.js";
import { entry, taught } from "./fixtures.js";
import { setupDom } from "./dom.js";
import { withSeats } from "./helpers.js";

await withSeats();

const MWF = ["monday", "wednesday", "friday"];

test("blocks name their course when the grid holds several courses", () => {
  setupDom();
  const cal = renderCalendar([
    entry("CSE", "2221", "Software I", [taught(1001, MWF, "9:00 AM", "9:55 AM", ["Paolo Bucci"])]),
    entry("MATH", "2568", "Linear Algebra", [taught(2001, MWF, "11:30 AM", "12:25 PM", ["Ann Lee"])]),
  ], "1268");
  const who = cal.querySelectorAll(".cal-who").map((n) => n.textContent);
  assert.ok(who.includes("CSE 2221 · Paolo Bucci"), who.join(" | "));
  assert.ok(who.includes("MATH 2568 · Ann Lee"), who.join(" | "));
});

test("a single course's grid shows names only", () => {
  setupDom();
  const cal = renderCalendar([
    entry("CSE", "2221", "Software I", [taught(1001, MWF, "9:00 AM", "9:55 AM", ["Paolo Bucci"])]),
  ], "1268");
  assert.equal(cal.querySelector(".cal-who").textContent, "Paolo Bucci");
});
