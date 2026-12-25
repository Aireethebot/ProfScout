// ProfScout as MCP tools, so an AI agent can search OSU classes, read historical
// grades and ratings, and build conflict-free schedules for a student.
//
// It runs ProfScout's own modules (js/), so matching, seat and grade rules are the
// same as the site's. Live class data comes from Ohio State's API; seats,
// ratings, grades and trends come from ProfScout's saved snapshots on the live
// site (or a local checkout with FINDER_DATA=local).

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE = "https://aireethebot.github.io/ProfScout/";
const LOCAL = process.env.FINDER_DATA === "local";

// ProfScout's modules fetch "data/x.json" relative to the page. Point those at the
// live site, or at this checkout when FINDER_DATA=local.
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  if (/^[a-z]+:/i.test(url)) return realFetch(input, init);
  if (LOCAL) {
    try {
      const body = await readFile(path.join(ROOT, url));
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    } catch {
      return new Response("", { status: 404 });
    }
  }
  return realFetch(new URL(url, SITE), init);
};

const { fetchTerms, searchAllPages } = await import("../js/api.js");
const { loadRatings, ratingFor, profileUrl } = await import("../js/ratings.js");
const { loadGrades, loadGradeCourse, gradesFor, gradeHistory, gradesOverall, gradesRange, instructorRow, aShare, SCALE } = await import("../js/grades.js");
const { loadSeats, openSeatsAcross, seatsFor, linkedTo, withSeatInstructors } = await import("../js/seats.js");
const { loadInstructorAssignments } = await import("../js/instructors.js");
const { loadTrend, trendFor } = await import("../js/trend.js");
const { instructorsOf, distinctMeetings, formatDays, formatTime, buildingOf } = await import("../js/format.js");
const { parseBlock, parseTime } = await import("./times.mjs");
const { exactCourse, filterCourses } = await import("../js/rank.js");
const { readStats } = await import("../js/search-index.js");
const {
  DEFAULT_GENERATOR_WEIGHTS, INSTRUCTION_MODES, describePackage, expandCoursePackages, generateSchedules, packageKey, instructionModeOf,
} = await import("../js/generator.js");

const round = (n, d = 2) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);
const DAY = { mon: "monday", tue: "tuesday", wed: "wednesday", thu: "thursday", fri: "friday", sat: "saturday", sun: "sunday" };

let termsCache = null;
async function terms() {
  if (termsCache) return termsCache;
  const live = await fetchTerms().catch(() => []);
  if (live.length) return (termsCache = live);
  // Ohio State's term list is often down while its search still works. Not
  // cached, so the next call asks again.
  const saved = await loadSeats();
  return (saved?.terms ?? []).map((t) => ({ code: String(t.term), name: t.termName ?? String(t.term) }))
    .sort((a, b) => b.code.localeCompare(a.code));
}

// Default to the newest published term: students use this to plan the next one.
async function resolveTerm(term) {
  const list = await terms();
  if (!term) return list[0]?.code;
  // With no list at all a code is taken at its word.
  if (!list.length && /^\d{4}$/.test(String(term).trim())) return String(term).trim();
  const wanted = String(term).toLowerCase().trim().replace(/^fall\b/, "autumn");
  const found = list.find((t) => t.code === wanted || t.name.toLowerCase() === wanted);
  if (!found) throw new Error(`"${term}" is not a term ProfScout can search. It has ${list.map((t) => t.name).join(", ")}.`);
  return found.code;
}

async function prepare(term) {
  await Promise.all([
    loadSeats(term).catch(() => null),
    loadRatings().catch(() => null),
    loadGrades().catch(() => null),
    loadTrend(term).catch(() => null),
    loadInstructorAssignments().catch(() => null),
  ]);
}

function normalizeCode(raw) {
  const m = readStats(raw).toUpperCase().replace(/\s+/g, " ").trim().match(/^([A-Z&]+)\s*([0-9]+[A-Z0-9.]*)$/);
  if (!m) throw new Error(`"${raw}" is not a course code like "CSE 2421".`);
  return `${m[1]} ${m[2]}`;
}

async function courseByCode(code, term) {
  const result = await searchAllPages({ q: code, term });
  const entry = exactCourse(result.courses, code);
  if (!entry) return { versions: versionsOf(result.courses, code) };
  return withSeatInstructors([entry], term)[0];
}

/** STAT 1430 is only ever taught as 1430.01 and 1430.02, which is what to ask for instead. */
const versionsOf = (courses, code) => [...new Set((courses ?? []).map(({ course }) => `${course.subject} ${course.catalogNumber}`))]
  .filter((other) => other.startsWith(`${code}.`)).sort();

/** Pass the person, not the name, where there is one: only the email rules out a namesake. */
function ratingSummary(who) {
  const r = ratingFor(who);
  if (!r) return null;
  return {
    avgRating: r.avgRating,
    numRatings: r.numRatings,
    avgDifficulty: r.avgDifficulty,
    wouldTakeAgainPercent: r.wouldTakeAgainPercent == null ? null : round(r.wouldTakeAgainPercent, 0),
    url: profileUrl(r.legacyId),
  };
}

function curveSummary(curve, compact = false) {
  if (!curve) return null;
  if (compact) return { gpa: round(curve.gpa), aShare: round(aShare(curve)), students: curve.n, terms: curve.terms };
  return {
    gpa: round(curve.gpa),
    aShare: round(aShare(curve)),
    students: curve.n,
    sections: curve.sections,
    terms: curve.terms,
    withdrew: curve.withdrew,
    distribution: Object.fromEntries(SCALE.map((g, i) => [g, curve.counts[i]])),
  };
}

function personSummary(person, course, compact) {
  return {
    name: person.name,
    email: person.email,
    rating: ratingSummary(person),
    gradesInThisCourse: curveSummary(gradesFor(person, course), compact),
  };
}

function meetingsOf(section) {
  return distinctMeetings(section).map((m) => ({
    days: formatDays(m) || null,
    time: formatTime(m) || null,
    where: buildingOf(m) || null,
  }));
}

function sectionSummary(section, course, term, compact = false) {
  const seats = seatsFor(section.classNumber, term);
  const trend = trendFor(section.classNumber, term);
  return {
    classNumber: String(section.classNumber),
    section: section.section,
    component: section.component,
    mode: instructionModeOf(section),
    meetings: meetingsOf(section),
    instructors: instructorsOf(section).map((p) => personSummary(p, course, compact)),
    seats: seats ? { enrolled: seats.enrolled, limit: seats.limit, waitlist: seats.waitlist, full: seats.full } : null,
    enrollmentChangeThisWeek: trend ? trend.change ?? null : null,
    linked: linkedTo(section.classNumber, term) ?? null,
  };
}

function text(obj) {
  return { content: [{ type: "text", text: JSON.stringify(obj, null, 1) }] };
}

async function guarded(fn) {
  try {
    return text(await fn());
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: error?.message ?? String(error) }] };
  }
}

const server = new McpServer({ name: "finder", version: "1.0.0" }, {
  instructions: [
    "ProfScout answers questions about Ohio State (Columbus) classes.",
    "Live sections, times, rooms and instructors come from Ohio State's class API.",
    "Seat counts come from Barrett's schedule, refreshed daily around registration and weekly otherwise; OSU's own seat numbers are wrong per section and are not used.",
    "Ratings are RateMyProfessors (about a third of instructors have one). Grades are historical distributions from a public records request, Spring 2018 to Spring 2026, per instructor and course.",
    "A missing rating or grade record means unknown, never bad. Say so instead of guessing.",
    "Term codes: 1 + two-digit year + 2/4/8 for Spring/Summer/Autumn (1272 = Spring 2027).",
  ].join(" "),
});

server.registerTool("finder_terms", {
  description: "List the terms Ohio State has published. The newest one is the default for every other tool.",
  inputSchema: {},
}, () => guarded(async () => {
  const list = await terms();
  return { default: await resolveTerm(), terms: list };
}));

server.registerTool("finder_search", {
  description: "Search classes by keyword, course code, subject or instructor name (e.g. 'machine learning', 'CSE 3', 'Bucci'). Returns matching courses with their section count and open seats.",
  inputSchema: {
    query: z.string().describe("What to search for"),
    term: z.string().optional().describe("Term code like 1272, or name like 'Spring 2027'. Defaults to the current term."),
    limit: z.number().int().min(1).max(50).optional().describe("Max courses to return, default 20"),
  },
}, ({ query, term, limit = 20 }) => guarded(async () => {
  const t = await resolveTerm(term);
  await prepare(t);
  const result = await searchAllPages({ q: query, term: t });
  const { primary } = filterCourses(result.courses ?? [], query);
  const courses = withSeatInstructors(primary, t).slice(0, limit).map(({ course, sections }) => {
    // A lecture and its lab are one seat, so only the main component counts.
    const main = sections.filter((s) => s.component === course.component);
    return {
      code: `${course.subject} ${course.catalogNumber}`,
      title: course.title,
      units: course.minUnits === course.maxUnits ? course.minUnits : `${course.minUnits}-${course.maxUnits}`,
      sections: sections.length,
      openSeats: openSeatsAcross(main.length ? main : sections, t),
      instructors: [...new Set(sections.flatMap((s) => instructorsOf(s).map((p) => p.name)))].slice(0, 8),
    };
  });
  return { term: t, matches: primary.length, courses };
}));

server.registerTool("finder_course", {
  description: "Everything about one course in one term: description and prereqs, then every section with days, times, room, mode, real seat counts, this week's enrollment change, and each instructor's RateMyProfessors rating and historical grade distribution in THIS course.",
  inputSchema: {
    code: z.string().describe("Course code, e.g. 'CSE 2421'"),
    term: z.string().optional(),
  },
}, ({ code, term }) => guarded(async () => {
  const t = await resolveTerm(term);
  const c = normalizeCode(code);
  await prepare(t);
  const entry = await courseByCode(c, t);
  if (!entry.course) return { term: t, code: c, offered: false, ...(entry.versions.length ? { offeredAs: entry.versions } : {}) };
  await loadGradeCourse(entry.course).catch(() => null);
  const { course, sections } = entry;
  return {
    term: t,
    code: c,
    offered: true,
    title: course.title,
    units: course.minUnits === course.maxUnits ? course.minUnits : `${course.minUnits}-${course.maxUnits}`,
    description: course.description,
    gradeRecords: gradesRange(),
    sections: sections.map((s) => sectionSummary(s, course, t)),
  };
}));

server.registerTool("finder_instructor", {
  description: "One instructor's RateMyProfessors rating and their historical grades (Spring 2018 to Spring 2026) in one subject, and per course. Pass a course code to also get their term-by-term grade history in that course.",
  inputSchema: {
    name: z.string().describe("Instructor's name as Ohio State lists it, e.g. 'Paolo Bucci'"),
    subject: z.string().optional().describe("Subject to load grade records for, e.g. 'CSE'. Needed for any grades unless course is given."),
    course: z.string().optional().describe("Course code for term-by-term history, e.g. 'CSE 2221'"),
  },
}, ({ name, subject, course }) => guarded(async () => {
  const [, records] = await Promise.all([loadRatings().catch(() => null), loadGrades().catch(() => null)]);
  const code = course ? normalizeCode(course) : null;
  const subj = code ? code.split(" ")[0] : readStats(subject).trim().toUpperCase();
  if (subj) await loadGradeCourse({ subject: subj }).catch(() => null);
  const person = { name };
  const out = {
    name,
    rating: ratingSummary(name),
    // Grade records load one subject at a time, so a total is only whole for one.
    ...(subj ? { subject: subj, gradesInSubject: curveSummary(gradesOverall(person, records ?? undefined, subj)) } : {}),
    gradeRecords: gradesRange(),
  };
  if (code) {
    const [s, n] = code.split(" ");
    const c = { subject: s, catalogNumber: n };
    out.course = code;
    out.gradesInCourse = curveSummary(gradesFor(person, c));
    out.historyByTerm = gradeHistory(person, c).map((h) => ({ term: h.label, ...curveSummary(h.curve) }));
  }
  // Looked up the way the grades are, so the two never disagree.
  const known = Boolean(instructorRow(person, records ?? undefined));
  if (!subj && known) out.note = "This person has grade records. Pass a subject or a course to see them.";
  else if (subj && known && !out.gradesInSubject) out.note = `This person has grade records, but none in ${subj}.`;
  else if (!out.rating && !known) out.note = "No rating or grade record matched this name. That means unknown, not bad.";
  return out;
}));

server.registerTool("finder_schedule", {
  description: "Build the best conflict-free schedules for a list of courses. Uses ProfScout's generator: it handles linked lecture/lab/recitation packages, skips full sections, respects busy times and time limits, and ranks by open seats, instructor rating, start/end times and gaps. Each result lists every section with times, instructors, ratings and historical grades.",
  inputSchema: {
    courses: z.array(z.string()).min(1).max(8).describe("Course codes, e.g. ['CSE 2421', 'CSE 2331', 'MATH 3345']"),
    term: z.string().optional(),
    earliest: z.string().optional().describe("No class before this time, e.g. '9:00am'"),
    latest: z.string().optional().describe("No class after this time, e.g. '5:00pm'"),
    busy: z.array(z.object({
      days: z.array(z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"])),
      start: z.string().describe("e.g. '12:00pm'"),
      end: z.string().describe("e.g. '2:00pm'"),
    })).optional().describe("Times the student can't take class (work, practice)"),
    includeFull: z.boolean().optional().describe("Allow full sections (waitlist). Default false."),
    modes: z.array(z.enum(["inPerson", "hybrid", "distance", "arranged"])).optional().describe("Allowed instruction modes, default all"),
    weights: z.object({
      seats: z.number().optional(), rating: z.number().optional(), lateStart: z.number().optional(),
      earlyEnd: z.number().optional(), compactGaps: z.number().optional(),
    }).optional().describe("How much each factor matters, 0 to ignore. Default 1 each."),
    limit: z.number().int().min(1).max(15).optional().describe("Schedules to return, default 5"),
  },
}, (args) => guarded(async () => {
  // Read first, so a time that makes no sense is refused before any lookup.
  const limits = { earliest: parseTime(args.earliest), latest: parseTime(args.latest) };
  const busy = (args.busy ?? []).map((b) => ({ days: b.days.map((d) => DAY[d]), ...parseBlock(b) }));
  const t = await resolveTerm(args.term);
  await prepare(t);
  const codes = args.courses.map(normalizeCode);
  const groups = [];
  const problems = [];
  for (const code of codes) {
    let entry = await courseByCode(code, t);
    if (!entry.course) {
      problems.push(`${code} is not offered in ${t}.${entry.versions.length ? ` It is offered as ${entry.versions.join(", ")}.` : ""}`);
      continue;
    }
    await loadGradeCourse(entry.course).catch(() => null);
    let expanded = expandCoursePackages(entry, t, linkedTo);
    if (expanded.missing.length) {
      const extra = [];
      for (const number of expanded.missing) {
        const found = await searchAllPages({ q: number, term: t }).catch(() => null);
        for (const e of found?.courses ?? []) {
          const s = (e.sections ?? []).find((x) => String(x.classNumber) === String(number));
          if (s) extra.push(s);
        }
      }
      entry = { ...entry, sections: [...entry.sections, ...extra] };
      expanded = expandCoursePackages(entry, t, linkedTo);
      if (expanded.missing.length) problems.push(`Could not resolve every linked section of ${code}.`);
    }
    groups.push({
      key: code,
      label: code,
      unmatched: expanded.unmatched,
      packages: expanded.packages.map((pkg) => ({
        ...describePackage(pkg, t, { seatsFor, ratingFor }),
        desiredKey: code,
        desiredLabel: code,
      })),
    });
  }
  if (problems.length && groups.length < codes.length) return { term: t, schedules: [], problems };

  const generated = generateSchedules(groups, {
    busy,
    weights: { ...DEFAULT_GENERATOR_WEIGHTS, ...(args.weights ?? {}) },
    ...limits,
    excludeFull: !args.includeFull,
    allowedModes: args.modes ?? INSTRUCTION_MODES,
    maxResults: args.limit ?? 5,
  });

  return {
    term: t,
    checked: generated.visited,
    truncated: generated.truncated,
    problems,
    blocked: generated.diagnostics.blockedGroups,
    // Only when nothing fits: pairs that never fit together, or else what to leave out.
    conflicts: generated.diagnostics.conflicts ?? [],
    fits_without: generated.diagnostics.without ?? [],
    schedules: generated.results.map((r) => ({
      score: round(r.score, 1),
      days: r.metrics.days,
      gapMinutes: r.metrics.gaps,
      minOpenSeats: r.metrics.minSeats,
      avgRating: round(r.metrics.rating),
      courses: r.packages.map((pkg) => ({
        code: `${pkg.course.subject} ${pkg.course.catalogNumber}`,
        title: pkg.course.title,
        sections: pkg.sections.map((s) => sectionSummary(s, pkg.course, t, true)),
        package: packageKey(pkg.sections),
        // Components the data does not link to these sections. The student may need one.
        ...(pkg.alsoOffers?.length ? { mayAlsoNeed: pkg.alsoOffers } : {}),
        // Sections of these kinds exist that could not be matched up, so are not offered.
        ...(pkg.leftOut?.length ? { otherUnmatched: pkg.leftOut } : {}),
      })),
    })),
  };
}));

await server.connect(new StdioServerTransport());
