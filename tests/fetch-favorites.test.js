import test from "node:test";
import assert from "node:assert/strict";

import { favorites } from "../scripts/fetch-favorites.mjs";
import { loadRatings } from "../js/ratings.js";
import { stubFetch } from "./helpers.js";
import { entry, taught } from "./fixtures.js";

const person = (legacyId, firstName, lastName) => ({ legacyId, firstName, lastName, avgRating: 5, numRatings: 60 });
const PEOPLE = [person(1, "Ada", "Gone"), person(2, "Satya", "Rao"), person(3, "Jeff", "Sutton"), person(4, "Bea", "Here"), person(5, "Cy", "Extra")];
const class1 = (name, email) => {
  const section = taught(1001, ["monday"], "9:00 AM", "9:55 AM", [name]);
  if (email) for (const meeting of section.meetings) for (const who of meeting.instructors) who.email = email;
  return [entry("CSE", "2221", "Software 1", [section])];
};
const CLASSES = {
  "Ada Gone": [],
  "Satya Rao": class1("Satyanarayana Rao"),
  // A namesake: classes come up under the name, but the rating is not theirs.
  "Jeff Sutton": class1("Jeffrey Sutton", "sutton.44@osu.edu"),
  "Bea Here": class1("Bea Here"),
  "Cy Extra": class1("Cy Extra"),
};

test("favorites skips people with no classes and namesakes, and stops when full", async (t) => {
  t.after(stubFetch({ "ratings.json": { professors: PEOPLE } }));
  await loadRatings("ratings.json");
  const asked = [];
  const find = async (name) => { asked.push(name); return CLASSES[name]; };
  assert.deepEqual(await favorites(PEOPLE, "1272", { find, wanted: 2 }), [2, 4]);
  assert.ok(!asked.includes("Cy Extra"), "kept searching after the list was full");
});
