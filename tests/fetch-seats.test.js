// The snapshotter without the writing half. The subject files are built to
// Barrett's real column map, so the parser has to accept them, and the term
// runs go through a Barrett served from memory rather than the network.

import test, { describe } from "node:test";
import assert from "node:assert/strict";

import {
  MAX_SUBJECT_FAILURES,
  linkGroups,
  parseSubjectFile,
  snapshotTerm,
  termProblem,
} from "../scripts/fetch-seats.mjs";
import { install } from "./barrett-mock.mjs";
import { BARRETT_COLUMNS, barrettFile, barrettLine } from "./fixtures.js";

// Two sections and the continuation row that carries the second one's other
// meeting time, which is the shape every subject file repeats.
const BODY = [
  { catalog: "1110", classNumber: "4817", room: "ONLINE", enrolled: 25, limit: 40, instructor: "M.Mallon" },
  "",
  { catalog: "1111", classNumber: "4818", days: "TR", time: "0350P", room: "BE0120", enrolled: 44, limit: 80, instructor: "D.Kline" },
  "                                            and   T       0220P-0340  BE0470",
  "",
  "waitlist report:",
];

// Lines lifted out of a live CSE file. The builder is only worth anything if it
// puts every field on the column a real file puts it on, so it is checked
// against those lines rather than against itself.
test("the fixture is built to the columns a live file uses", () => {
  assert.equal(
    barrettLine(BODY[0]),
    "     CSE 1110             4817 L                                      ONLINE      25/40       M.Mallon"
  );
  assert.equal(
    barrettLine(BODY[2]),
    "     CSE 1111             4818 L                  T R     0350P       BE0120      44/80       D.Kline"
  );
});

describe("where the column header is", () => {
  const parsed = (out) => out.sections.map((s) => [s.classNumber, s.enrolled, s.limit]);

  test("a published term parses every section with nothing left over", () => {
    const out = parseSubjectFile("CSE", "1268", barrettFile("CSE", "1268", BODY));
    assert.deepEqual(out.failures, []);
    assert.deepEqual(parsed(out), [["4817", 25, 40], ["4818", 44, 80]]);
    assert.equal(out.continuations, 1);
  });

  // Regression. The banner adds two lines, so counting three header lines
  // started the body on the column header and booked it as a residue failure.
  test("regression #91: the DRAFT banner does not become a residue failure", () => {
    const out = parseSubjectFile("CSE", "1268", barrettFile("CSE", "1268", BODY, { draft: true }));
    assert.deepEqual(out.failures, []);
    assert.deepEqual(parsed(out), [["4817", 25, 40], ["4818", 44, 80]]);
    assert.equal(out.continuations, 1);
  });

  // Without the column header the body position is a guess, and the wording can
  // turn up again in a trailer, so only the top of the file counts.
  test("an unrecognised column header stops the run", () => {
    const missing = barrettFile("CSE", "1268", BODY, { columns: null });
    assert.throws(() => parseSubjectFile("CSE", "1268", missing), /no column header/);

    const renamed = barrettFile(
      "CSE",
      "1268",
      [...BODY, "", "     CSE 1224               3", "     CSE 2111               4", BARRETT_COLUMNS],
      { columns: BARRETT_COLUMNS.replace("class#", "class no.") }
    );
    assert.throws(() => parseSubjectFile("CSE", "1268", renamed), /no column header/);
  });

  // A caller is allowed to write off a subject whose file did not load, so the
  // layout errors have to say they are something else: one renamed column is
  // every file at once, not one bad subject.
  test("a layout failure is tagged as one", () => {
    const cases = {
      "an unrecognised title": "not a Barrett file",
      "the wrong term": barrettFile("CSE", "1264", BODY),
      "no column header": barrettFile("CSE", "1268", BODY, { columns: null }),
    };
    for (const [what, text] of Object.entries(cases)) {
      assert.throws(() => parseSubjectFile("CSE", "1268", text), (err) => err.layout === true, what);
    }
  });

  // Counting two lines past the column header would silently drop this section,
  // and a dropped line leaves no residue, so nothing would report it.
  test("a section directly under the column header is still parsed", () => {
    const tight = barrettFile("CSE", "1268", BODY, { draft: true, gap: false });
    const out = parseSubjectFile("CSE", "1268", tight);
    assert.deepEqual(out.failures, []);
    assert.equal(out.sections.length, 2);
  });

  test("a short-session marker is not stored as an instructor", () => {
    const text = barrettFile("CSE", "1268", [
      { catalog: "2501", classNumber: "7099", enrolled: 0, limit: 5, instructor: "{7W2}" },
    ]);
    const out = parseSubjectFile("CSE", "1268", text);
    assert.equal(out.sections[0].instructor, "");
  });
});

describe("what holds a term back", () => {
  const SUBJECTS = Array.from({ length: 12 }, (_, i) => `SUBJ${String(i).padStart(2, "0")}`);

  const termStats = (extra) => ({
    term: "1268",
    sourceUpdated: "2026-08-18",
    subjectsOffered: 241,
    subjectsFailed: 0,
    subjectsUnparsed: 0,
    sectionsParsed: 17680,
    residueRate: 0,
    ...extra,
  });

  // Regression. mapLimit runs on Promise.all, so a subject that threw used
  // to reject the whole term and take every other subject's sections with it.
  // A 403 is fatal on the first attempt, so it reaches that catch without
  // sitting through the retry ladder a 5xx earns.
  test("regression #93: a subject that never loads does not sink the term", async () => {
    const restore = install({ subjects: SUBJECTS, published: ["1268"], failing: ["SUBJ07"] });
    try {
      const { snapshot, stats, fetchErrors } = await snapshotTerm("1268", SUBJECTS);
      assert.equal(stats.subjectsFailed, 1);
      assert.equal(stats.subjectsOffered, 11);
      assert.equal(stats.sectionsParsed, 44, "the other 11 subjects still parsed");
      assert.match(fetchErrors[0], /SUBJ07/);
      assert.match(fetchErrors[0], /403/);
      assert.deepEqual(snapshot.sections["10000"], [26, 40, 0, "M.Mallon"], "SUBJ00 is in the snapshot");
      assert.equal(snapshot.sections["10700"], undefined, "SUBJ07 is not, its sections read as unknown");
    } finally {
      restore();
    }
  });

  // A file that arrived and would not parse is Barrett changing shape, which is
  // the one thing the new tolerance must not swallow.
  test("regression #93: a subject file that will not parse holds the term back", async () => {
    const restore = install({ subjects: SUBJECTS, published: ["1268"], mislabelled: ["SUBJ03"] });
    try {
      const { stats, parseErrors } = await snapshotTerm("1268", SUBJECTS);
      assert.equal(stats.subjectsUnparsed, 1);
      assert.equal(stats.subjectsFailed, 0, "a header mismatch is not a failed request");
      assert.match(parseErrors[0], /SUBJ03: header term 1264 is not 1268/);
      assert.match(termProblem(termStats({ subjectsUnparsed: 1 })), /did not parse/);
    } finally {
      restore();
    }
  });

  // An earlier fix made a missing column header throw so a Barrett rename is loud. That
  // throw lands in the catch this branch added, so it has to reach the counter
  // with no tolerance rather than the one that writes off five bad subjects.
  test("a layout error counts as unparsed, not as a tolerated failed request", async () => {
    const restore = install({ subjects: SUBJECTS, published: ["1268"], layoutBroken: ["SUBJ05"] });
    try {
      const { stats, parseErrors } = await snapshotTerm("1268", SUBJECTS);
      assert.equal(stats.subjectsUnparsed, 1);
      assert.equal(stats.subjectsFailed, 0);
      assert.match(parseErrors[0], /SUBJ05: no column header/);
      assert.match(
        termProblem(termStats({ subjectsUnparsed: stats.subjectsUnparsed })),
        /did not parse/,
        "one renamed column is enough to hold the term"
      );
    } finally {
      restore();
    }
  });

  test("regression #93: a term that parsed nothing is reported, not thrown", () => {
    assert.equal(termProblem(termStats({ subjectsOffered: 0, sectionsParsed: 0 })), "term 1268: no sections parsed");
    assert.equal(termProblem(termStats({})), null, "a healthy term has no problem to report");
  });

  test("regression #93: a few failed subjects pass, a lot do not", () => {
    assert.equal(termProblem(termStats({ subjectsFailed: MAX_SUBJECT_FAILURES })), null);
    assert.match(
      termProblem(termStats({ subjectsFailed: MAX_SUBJECT_FAILURES + 1 })),
      /subject requests failed/
    );
  });

  // Regression. Every subject file of a term Barrett has not
  // published yet carries the DRAFT banner. While that banner counted as a row
  // the parser could not read it was one failure in every file, and an earlier fix holds a
  // term back on its residue, so the term refused the day it became searchable.
  test("regression #59: a DRAFT term leaves nothing for the residue gate", async () => {
    const restore = install({ subjects: SUBJECTS, published: ["1272"], draft: ["1272"] });
    try {
      const { stats, refusals } = await snapshotTerm("1272", SUBJECTS);
      assert.equal(stats.residueFailures, 0, "the banner is not a row that failed to parse");
      assert.deepEqual(refusals.filter(Boolean), [], "and no subject file is over the per-file rate");
      assert.equal(termProblem(termStats({ term: "1272", residueRate: stats.residueRate })), null);

      // One banner line per subject file is what the term gate used to be shown.
      const noise = SUBJECTS.length / (stats.sectionsParsed + SUBJECTS.length);
      assert.match(termProblem(termStats({ term: "1272", residueRate: noise })), /residue rate/);
    } finally {
      restore();
    }
  });

  test("failed subjects that hold much of the term keep the old file", () => {
    const stats = (sectionsParsed, subjectsFailed) => termStats({ subjectsFailed, sectionsParsed });
    assert.equal(termProblem(stats(9900, 5), { previous: 10000 }), null);
    assert.match(termProblem(stats(9100, 5), { previous: 10000 }), /took 900 of 10000 sections/);
    assert.equal(termProblem(stats(9800, 0), { previous: 10000 }), null, "a normal day");
    assert.match(termProblem(stats(9100, 0), { previous: 10000 }), /900 of 10000 sections are gone/, "files that answer 404 are not failures");
    assert.equal(termProblem(stats(9100, 0), { previous: 10000, force: true }), null);
  });

  test("the subject floor and the layout check still stop a term", () => {
    assert.match(termProblem(termStats({ subjectsOffered: 49 })), /only 49 subjects/);
    assert.match(termProblem(termStats({ residueRate: 0.01 })), /residue rate .* exceeds/);
  });
});

describe("registration packages", () => {
  const parse = (rows) => {
    const out = parseSubjectFile("MATH", "1268", barrettFile("MATH", "1268", rows));
    assert.deepEqual(out.failures, [], "every built line has to survive the residue check");
    return out;
  };

  const LECTURE = { catalog: "1151", classNumber: "17826", component: "L", enrolled: 100, limit: 198 };
  const RECITATION = { catalog: "1151", classNumber: "17827", component: "R", autoEnroll: "(17826)", enrolled: 33, limit: 33 };

  test("the autoenroll column survives the parse", () => {
    const { sections } = parse([LECTURE, RECITATION]);
    assert.equal(sections[0].autoEnroll, "");
    assert.equal(sections[1].autoEnroll, "(17826)");
    assert.equal(sections[1].classNumber, "17827");
    assert.equal(sections[1].component, "R");
  });

  test("a group is the parent first, then what enrolls into it", () => {
    const { sections } = parse([LECTURE, RECITATION]);
    assert.deepEqual(linkGroups(sections), [["17826", "17827"]]);
  });

  // The direction is the whole point. Barrett writes the arrow on the recitation,
  // pointing at the lecture, and both ends mean different things: the lecture is
  // what you also get, the recitations are the ways in.
  test("regression #67: one lecture with many labs is one group, not one blob", () => {
    const { sections } = parse([
      { catalog: "2540", classNumber: "28825", component: "L", enrolled: 528, limit: 528 },
      { catalog: "2540", classNumber: "28827", component: "B", autoEnroll: "(28825)", enrolled: 22, limit: 22 },
      { catalog: "2540", classNumber: "28828", component: "B", autoEnroll: "(28825)", enrolled: 4, limit: 22 },
    ]);
    const groups = linkGroups(sections);
    assert.equal(groups.length, 1, "one parent, one group");
    assert.deepEqual(groups[0], ["28825", "28827", "28828"]);
    // Neither lab is a member of the other's registration, so a full lab cannot
    // pull an open one off the screen with it.
    assert.equal(groups.filter((g) => g[0] === "28827").length, 0);
  });

  test("a row naming two parents joins both groups", () => {
    const { sections } = parse([
      { catalog: "1200", classNumber: "19726", component: "L" },
      { catalog: "1200", classNumber: "19727", component: "B" },
      { catalog: "1200", classNumber: "19728", component: "R", autoEnroll: "(19726,19727)" },
    ]);
    assert.deepEqual(linkGroups(sections), [["19726", "19728"], ["19727", "19728"]]);
  });

  test("groups sort by number, parent and children alike", () => {
    const { sections } = parse([
      { catalog: "1151", classNumber: "18202", component: "L" },
      { catalog: "1151", classNumber: "24639", component: "R", autoEnroll: "(18202)" },
      { catalog: "1151", classNumber: "18203", component: "R", autoEnroll: "(18202)" },
      { catalog: "1125", classNumber: "18027", component: "L" },
      { catalog: "1125", classNumber: "18028", component: "R", autoEnroll: "(18027)" },
    ]);
    assert.deepEqual(linkGroups(sections), [
      ["18027", "18028"],
      ["18202", "18203", "24639"],
    ]);
  });

  test("a section that autoenrolls into itself is not its own partner", () => {
    const { sections } = parse([
      { catalog: "1151", classNumber: "17826", component: "L", autoEnroll: "(17826)" },
    ]);
    assert.deepEqual(linkGroups(sections), []);
  });

  test("a parent Barrett does not publish is dropped, not written as a bare number", () => {
    // 18 of these in Summer 2026, for instance PHR 7000.11 section 10618 naming
    // 10616. There is no row to read seats from and nothing the site can look the
    // number up in.
    const { sections } = parse([
      { catalog: "7000.11", classNumber: "10618", component: "L", autoEnroll: "(10616)" },
    ]);
    assert.deepEqual(linkGroups(sections), []);
  });

  test("no autoenroll column anywhere is no groups, not an empty one", () => {
    const { sections } = parse([LECTURE]);
    assert.deepEqual(linkGroups(sections), []);
  });
});
