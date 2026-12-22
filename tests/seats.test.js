import test from "node:test";
import assert from "node:assert/strict";

import { withSeats } from "./helpers.js";
import { SEATS_INDEX, SEATS_TERMS } from "./fixtures.js";

// Both terms loaded, so the cross-term guard can be tested for real rather
// than by the absence of data.
const seats = await withSeats(["1268", "1262"]);

test("seatsFor reports an open section", () => {
  assert.deepEqual(seats.seatsFor("1001", "1268"), { enrolled: 30, limit: 40, waitlist: 0, full: false });
});

test("Barrett instructors are parsed without changing seat reads", () => {
  assert.deepEqual(seats.instructorsFor("1001", "1268"), [
    { displayName: "P. Bucci", email: null, role: "PI", source: "barrett" },
  ]);
  assert.deepEqual(seats.instructorsFor("1002", "1268"), [
    { displayName: "S. Gomori", email: null, role: "PI", source: "barrett" },
    { displayName: "A. Meghrazi", email: null, role: "TA", source: "barrett" },
    { displayName: "J. Weiler", email: null, role: "SI", source: "barrett" },
  ]);
  assert.deepEqual(seats.instructorsFor("1003", "1268"), [], "old three-column rows stay compatible");
});

test("Barrett fills an unpublished primary instructor without replacing Ohio State's", () => {
  const missing = [{ course: {}, sections: [{ classNumber: "1001", meetings: [] }] }];
  const [filled] = seats.withSeatInstructors(missing, "1268");
  assert.equal(filled.sections[0].fallbackInstructors[0].displayName, "P. Bucci");
  assert.notEqual(filled.sections[0], missing[0].sections[0], "the API response is not mutated");

  const published = [{ course: {}, sections: [{
    classNumber: "1001",
    meetings: [{ instructors: [{ displayName: "Paolo Bucci", role: "PI" }] }],
  }] }];
  const [kept] = seats.withSeatInstructors(published, "1268");
  assert.equal(kept.sections[0], published[0].sections[0]);
  assert.equal(kept.sections[0].fallbackInstructors, undefined);
});

test("seatsFor calls a section at capacity full", () => {
  const row = seats.seatsFor("1002", "1268");
  assert.equal(row.full, true);
  assert.equal(row.waitlist, 3);
});

test("seatsFor calls a section over capacity full, which OSU's own API does not", () => {
  const row = seats.seatsFor("1003", "1268");
  assert.equal(row.enrolled, 41);
  assert.equal(row.limit, 40);
  assert.equal(row.full, true);
});

test("seatsFor accepts a numeric class number and a numeric term", () => {
  assert.equal(seats.seatsFor(1001, 1268).enrolled, 30);
});

test("seatsFor defaults a missing waitlist column to zero", () => {
  assert.equal(seats.seatsFor("1007", "1268").waitlist, 0);
});

test("an absent class number is unknown, never zero", () => {
  assert.equal(seats.seatsFor("9999", "1268"), null);
  assert.equal(seats.seatsFor(undefined, "1268"), null);
});

test("seatsFor refuses a malformed row", () => {
  assert.equal(seats.seatsFor("1005", "1268"), null, "row too short");
  assert.equal(seats.seatsFor("1006", "1268"), null, "enrolled is not a number");
});

// Regression. [0, 0, 1] is a section with no published capacity, often
// with someone already waiting. Rendering it as 0/0 reads as wide open.
test("regression #31: a zero limit is unknown capacity, not an empty section", () => {
  assert.equal(seats.seatsFor("1004", "1268"), null);
});

// Regression. The snapshot covers one term while the UI offers three.
test("regression #23: a term that is not loaded reads as unknown, not as another term", async () => {
  // The original guard compared one snapshot's term against the requested one.
  // Since an earlier fix seats are keyed by term, so the guard is structural: a term with
  // nothing loaded has no map to read and cannot borrow another term's rows.
  const partial = await withSeats(["1268"], "?autumn-only");
  assert.equal(partial.seatsFor("1001", "1268").enrolled, 30, "the loaded term resolves");
  assert.equal(partial.seatsFor("1001", "1262"), null, "Spring is listed but not loaded");
  // Three distinct answers, none of which collapse into each other:
  //   ready   its seats are in hand
  //   unknown Barrett has this term, we have not fetched it
  //   missing Barrett publishes nothing for this term, which is settled
  assert.equal(partial.seatsStatus("1268"), "ready");
  assert.equal(partial.seatsStatus("1262"), "unknown", "listed but never fetched");
  assert.equal(partial.seatsStatus("9999"), "missing", "not published at all");
});

test("regression #23: seatsFor returns null when no term was asked for", () => {
  assert.equal(seats.seatsFor("1001", null), null);
  assert.equal(seats.seatsFor("1001", undefined), null);
  assert.equal(seats.seatsFor("1001", ""), null);
});

test("seatsTerm and seatsUpdated answer per term", () => {
  // Barrett freezes a term once it is over, so the dates genuinely differ.
  // A single snapshot-wide date would stamp Autumn's freshness onto Spring.
  assert.equal(seats.seatsTerm("1268"), "1268");
  assert.equal(seats.seatsUpdated("1268"), "2026-08-18");
  assert.equal(seats.seatsUpdated("1262"), "2026-04-27");
});

// tests/contract.test.js holds the shipped snapshot to this, but nothing held
// the fixture to it, and the two halves are read by different functions: the
// landing screen counts sections off the index while every row comes from the
// term file. An earlier fix puts that count on screen before the term file has landed.
test("the index counts the sections its term file actually holds", () => {
  assert.deepEqual(SEATS_INDEX.terms.map((t) => t.term).sort(), Object.keys(SEATS_TERMS).sort(),
    "the index and the term files have to be about the same terms");
  for (const { term } of SEATS_INDEX.terms) {
    assert.equal(seats.seatsSectionCount(term), Object.keys(SEATS_TERMS[term].sections).length,
      `term ${term} does not hold what the index says`);
  }
  assert.equal(seats.seatsSectionCount("9999"), 0, "a term with no entry counts nothing, rather than throwing");
});

test("regression #23: the same class number resolves per term, never across", () => {
  // 1001 exists in both fixtures with different numbers, so a cross-term leak
  // would show up as the wrong figure rather than as missing data.
  assert.equal(seats.seatsFor("1001", "1268").enrolled, 30);
  assert.equal(seats.seatsFor("1001", "1262").enrolled, 10);
  assert.equal(seats.seatsFor("2001", "1268"), null, "a Spring-only section is not served for Autumn");
});

test("a term the index does not list is settled, not pending", () => {
  // "missing" and "loading" must not collapse: one is an answer, one is a wait.
  assert.equal(seats.seatsStatus("1268"), "ready");
  assert.equal(seats.seatsStatus("9999"), "missing");
  assert.equal(seats.seatsFor("1001", "9999"), null);
});

// Barrett's autoenroll column is what ProfScout pairs on, because OSU's own
// API gives all 22 CSE 2221 sections the same autoEnrollSection1, which would
// mean eleven lectures sharing one lab.
test("linkedTo reads a package in both directions", () => {
  // 1010 is a lab under lecture 1002.
  assert.deepEqual(seats.linkedTo("1010", "1268"), { enrolls: ["1002"], enrolledBy: [] });
  assert.deepEqual(seats.linkedTo("1002", "1268"), { enrolls: [], enrolledBy: ["1010", "1013", "1014"] });
});

test("linkedTo keeps a lecture's recitations apart from each other", () => {
  // The two recitations are alternatives, not partners. Flattening the package
  // into one undirected group would make each of them the other's partner.
  assert.deepEqual(seats.linkedTo("1001", "1268").enrolledBy, ["1011", "1012", "1013"]);
  assert.deepEqual(seats.linkedTo("1011", "1268"), { enrolls: ["1001"], enrolledBy: [] });
});

test("linkedTo carries both parents when Barrett names two", () => {
  assert.deepEqual(seats.linkedTo("1013", "1268").enrolls, ["1001", "1002"]);
});

test("linkedTo accepts numbers, and answers per term", () => {
  assert.deepEqual(seats.linkedTo(1010, 1268).enrolls, ["1002"]);
  assert.equal(seats.linkedTo("1010", "1262"), null, "Spring has no groups of its own");
});

test("an absent link is unknown, not a section that stands alone", () => {
  assert.equal(seats.linkedTo("1003", "1268"), null, "Barrett names no partner");
  assert.equal(seats.linkedTo("9999", "1268"), null);
  assert.equal(seats.linkedTo(undefined, "1268"), null);
  assert.equal(seats.linkedTo("1010", null), null);
});

test("what linkedTo hands back is not the cached index", () => {
  seats.linkedTo("1002", "1268").enrolledBy.push("9999");
  assert.deepEqual(seats.linkedTo("1002", "1268").enrolledBy, ["1010", "1013", "1014"]);
});

test("linkedTo reads null from a snapshot written before groups existed", async () => {
  // Every committed snapshot is like this until the nightly job runs again.
  const older = await withSeats(["1262"], "?no-groups");
  assert.equal(older.seatsFor("2001", "1262").full, true, "the same file still has seats");
  assert.equal(older.linkedTo("2001", "1262"), null);
});

test("nothing is known before a snapshot is loaded", async () => {
  const fresh = await import("../js/seats.js?unloaded");
  assert.equal(fresh.seatsTerm("1268"), null);
  assert.equal(fresh.seatsUpdated("1268"), null);
  assert.equal(fresh.seatsFor("1001", "1268"), null);
  assert.equal(fresh.seatsStatus("1268"), "unknown", "not loaded is not the same as not published");
  assert.equal(fresh.seatsFailed("1268"), false, "never tried is not the same as failed");
});

test("a term the index does not list is not a failure", () => {
  assert.equal(seats.seatsFailed("1268"), false);
  assert.equal(seats.seatsFailed("9999"), false, "Barrett publishing nothing is an answer");
});

test("loadSeats caches, so a second call does not fetch again", async () => {
  // fetch is no longer stubbed here, so a real fetch would throw or hang.
  const again = await seats.loadSeats("1268", "never-fetched.json");
  assert.ok(again.terms.some((t) => t.term === "1268"));
});

test("a lecture has no more open seats than its recitations can take", async () => {
  const { stubFetch } = await import("./helpers.js");
  const mod = await import("../js/seats.js?open");
  const restore = stubFetch({
    "seats.json": { terms: [{ term: "1272", file: "s.json", sections: 6 }] },
    "s.json": { sections: {
      1: [61, 120, 0], 2: [30, 30, 0], 3: [31, 32, 0],
      // Barrett does not account for everyone here, so the cap would be a guess.
      4: [61, 120, 0], 5: [20, 21, 0],
    }, groups: [[1, 2, 3], [4, 5]] },
  });
  try { await mod.loadSeats("1272", "seats.json"); } finally { restore(); }
  assert.equal(mod.openSeats(1, "1272"), 1);
  assert.equal(mod.openSeats(2, "1272"), 0);
  assert.equal(mod.openSeats(4, "1272"), 59);
  assert.equal(mod.openSeats(9, "1272"), null);
});

test("seats across a lecture and its own labs are counted once", async () => {
  const { stubFetch } = await import("./helpers.js");
  const mod = await import("../js/seats.js?across");
  const restore = stubFetch({
    "seats.json": { terms: [{ term: "1272", file: "s.json", sections: 4 }] },
    "s.json": { sections: { 1: [7, 8, 0], 2: [7, 8, 0], 3: [6, 8, 0], 4: [6, 8, 0], 6: [0, 5, 0] }, groups: [[1, 2], [3, 4], [5, 6]] },
  });
  try { await mod.loadSeats("1272", "seats.json"); } finally { restore(); }
  const across = (...numbers) => mod.openSeatsAcross(numbers.map((classNumber) => ({ classNumber })), "1272");
  assert.equal(across(1, 2, 3, 4), 3);
  assert.equal(across(2, 4), 3, "labs alone still count");
  assert.equal(across(5, 6), 5, "a lab whose lecture has no published count still counts");
  assert.equal(across(5), null);
});
