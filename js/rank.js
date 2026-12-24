// In plain English: Cleans up OSU's search results: merges duplicate courses and puts the course you actually
// typed first, since OSU returns lots of loosely related courses.
//
// The API matches loosely: "CSE 2221" returns 1281 items across 7 pages, and
// page one alone carries CSE 2231, 2321, 5022 and more. It also splits some
// courses across duplicate records. So results get merged and reordered here
// before anyone sees them.

import { instructorsOf } from "./format.js";
import { instructorMatches, normalizeSearch, spaceCourseCode } from "./search-index.js";

const SUBJECT_RE = /^[A-Z]{2,8}$/;
const NUMBER_RE = /^\d{3,4}(\.\d+)?[A-Z]*$/;

// A base catalog number names its decimal variants too: STAT 3470 is the
// family containing STAT 3470.01 and 3470.02. A query that names a variant is
// still exact, and suffixes such as 3470H are separate courses rather than
// members of the decimal family.
function catalogMatch(query, catalog) {
  const wanted = String(query ?? "").toUpperCase();
  const actual = String(catalog ?? "").toUpperCase();
  if (!wanted || !actual) return 0;
  if (actual === wanted) return 2;
  if (/^\d{3,4}$/.test(wanted) && actual.startsWith(`${wanted}.`)) return 1;
  return 0;
}

export function parseQuery(raw) {
  const tokens = spaceCourseCode(raw).trim().toUpperCase().split(/\s+/).filter(Boolean);
  return {
    raw: (raw ?? "").trim(),
    tokens,
    subject: tokens.find((t) => SUBJECT_RE.test(t)) ?? null,
    number: tokens.find((t) => NUMBER_RE.test(t)) ?? null,
  };
}

/** Merge records that describe the same course, keeping every section. */
export function mergeCourses(entries) {
  const merged = new Map();
  for (const entry of entries ?? []) {
    const course = entry?.course;
    if (!course) continue;
    const key = `${course.subject}|${course.catalogNumber}|${course.title}`;
    const existing = merged.get(key);
    if (existing) {
      const seen = new Set(existing.sections.map((s) => String(s.classNumber)));
      for (const section of entry.sections ?? []) {
        if (!seen.has(String(section.classNumber))) existing.sections.push(section);
      }
    } else {
      merged.set(key, { course, sections: [...(entry.sections ?? [])] });
    }
  }
  return [...merged.values()];
}

/**
 * One course by its exact code, or null. Ohio State lists many 5000-level
 * courses twice, once per career, and the student may only register under their
 * own, so the undergraduate listing wins where there is one. A long course
 * comes in several pieces, which are put back together.
 */
export function exactCourse(entries, code) {
  const [subject, number] = String(code).toUpperCase().split(" ");
  const listed = (entries ?? []).filter(({ course }) => String(course?.subject).toUpperCase() === subject
    && String(course?.catalogNumber).toUpperCase() === number);
  const first = listed.find(({ course }) => course.academicCareer === "Undergraduate") ?? listed[0];
  if (!first) return null;
  const sections = new Map(listed.filter(({ course }) => course.academicCareer === first.course.academicCareer)
    .flatMap((entry) => entry.sections ?? []).map((section) => [String(section.classNumber), section]));
  return { ...first, sections: [...sections.values()] };
}

function scoreCourse({ course, sections }, parsed) {
  const subject = (course.subject ?? "").toUpperCase();
  const number = (course.catalogNumber ?? "").toUpperCase();
  const title = (course.title ?? "").toUpperCase();

  let score = 0;
  const subjectHit = parsed.subject && subject === parsed.subject;
  const numberMatch = parsed.number ? catalogMatch(parsed.number, number) : 0;
  const numberHit = numberMatch === 2;

  if (subjectHit && numberHit) score += 1000;
  else if (subjectHit && numberMatch === 1) score += 900;
  else {
    if (subjectHit) score += 120;
    if (numberHit) score += 90;
  }

  // A bare number query should still favour the course someone meant.
  if (!parsed.subject && numberMatch) score += numberHit ? 60 : 50;

  for (const token of parsed.tokens) {
    if (token === subject || token === number) continue;
    if (title.includes(token)) score += 25;
  }

  if (parsed.tokens.length) {
    const names = sections.flatMap((s) => instructorsOf(s).map((i) => i.name.toUpperCase()));
    if (names.some((name) => instructorMatches(name, parsed.raw))) score += 200;
  }

  // Inside an explicitly requested course family, catalog order is the useful
  // stable order (.01, .02, ...). For loose matches, prefer the larger, more
  // commonly taken offering.
  if (!(subjectHit && numberMatch)) score += Math.min(sections.length, 30) / 100;
  return score;
}

const NON_TEACHING_COMPONENTS = new Set([
  "Independent Study",
  "Research",
  "Thesis Research",
  "Dissertation",
]);

/**
 * Independent study, research and thesis courses carry dozens of one-student
 * sections with no meeting pattern. CSE 4193 alone has 66. They are real, but
 * nobody searching a subject wants them, so they stay out of generic results
 * and remain reachable by name.
 */
export function isIndividualStudy({ course, sections }) {
  if (!sections?.length) return false;
  const scheduled = sections.some((s) =>
    (s.meetings ?? []).some((m) => m.monday || m.tuesday || m.wednesday || m.thursday || m.friday || m.saturday || m.sunday)
  );
  if (scheduled) return false;
  const components = new Set(sections.map((s) => s.component).filter(Boolean));
  if ([...components].every((c) => NON_TEACHING_COMPONENTS.has(c))) return true;
  return /individual studies|research|thesis|dissertation/i.test(course.title ?? "");
}

/**
 * Split results into what was asked for and what merely matched.
 *
 * Ranking alone left 103 courses on screen for "CSE 2321". Ordering the noise
 * correctly is not the same as removing it.
 */
export function filterCourses(entries, rawQuery) {
  const parsed = parseQuery(rawQuery);
  const ranked = rankCourses(entries, rawQuery);
  if (!ranked.length) return { primary: [], related: [], reason: "none" };

  const wantsStudy = /individual|research|thesis|dissertation/i.test(parsed.raw);
  // A class number typed on its own, as copied from a section.
  const classNumber = parsed.tokens.length === 1 && /^\d{4,5}$/.test(parsed.tokens[0]) ? parsed.tokens[0] : null;
  const holdsClass = ({ sections }) => Boolean(classNumber)
    && sections.some((section) => String(section.classNumber) === classNumber);
  const demoted = (e) => !wantsStudy && isIndividualStudy(e) && !holdsClass(e);
  const setAside = ranked.filter(demoted);
  const pool = ranked.filter((e) => !demoted(e));
  // Nothing is ever discarded outright. Demoted results move to `related` so a
  // student who really did want CSE 4193 can still reach it.
  if (!pool.length) return { primary: ranked.slice(0, 25), related: ranked.slice(25), reason: "ranked" };

  // Nothing typed means nothing to rank, so cutting at 25 would bury most of a
  // requirement browse under "related" and then report 25 as the whole answer.
  if (!parsed.tokens.length) return { primary: pool, related: setAside, reason: "all" };

  // A subject plus catalog number is unambiguous. An unsuffixed number names
  // its decimal family, while a query that includes .01 or .02 stays exact.
  if (parsed.subject && parsed.number) {
    const exact = pool.filter(
      (e) =>
        (e.course.subject ?? "").toUpperCase() === parsed.subject &&
        catalogMatch(parsed.number, e.course.catalogNumber) > 0
    );
    if (exact.length) {
      const rest = [...pool.filter((e) => !exact.includes(e)), ...setAside];
      return { primary: exact, related: rest, reason: "exact" };
    }
  }

  // Otherwise keep what scores near the top and drop the long tail.
  const relevant = pool.filter((entry) => {
    const title = `${entry.course.subject} ${entry.course.catalogNumber} ${entry.course.title} ${entry.course.subjectDesc ?? ""}`.toUpperCase();
    return holdsClass(entry) || parsed.tokens.every((token) => title.includes(token))
      || entry.sections.some((section) => instructorsOf(section).some((person) => instructorMatches(person.name, parsed.raw)));
  });
  if (!relevant.length) return { primary: [], related: ranked, reason: "none" };
  const scored = relevant.map((entry) => ({ entry, score: scoreCourse(entry, parsed) + (holdsClass(entry) ? 100 : 0) }));
  const best = Math.max(...scored.map((s) => s.score));
  const floor = best > 200 ? best * 0.25 : 0;
  const kept = scored.filter((s) => s.score >= floor).map((s) => s.entry);
  const primary = kept.slice(0, 25);
  const related = [...kept.slice(25), ...pool.filter((e) => !kept.includes(e)), ...setAside];
  return { primary, related, reason: "ranked" };
}

const NAME_SUFFIX = /^(jr|sr|ii|iii|iv|v)$/;

/** A name's words, the parts of its surname (two when hyphenated) and its middle initials. */
function nameParts(name) {
  const parts = String(name ?? "").trim().split(/\s+/).map(normalizeSearch).filter(Boolean);
  while (parts.length > 1 && NAME_SUFFIX.test(parts.at(-1))) parts.pop();
  return {
    words: parts.flatMap((part) => part.split(" ")),
    surname: parts.at(-1)?.split(" ") ?? [],
    // Ohio State repeats some first names: "Michael Michael Wade".
    middles: parts.slice(1, -1).filter((part) => part !== parts[0]).map((part) => part[0]),
  };
}

/** Every chosen word, as often as it was chosen, with the same surname. Chen Chen is not every Chen. */
function sameSurnameAndWords(listed, chosen) {
  const words = [...listed.words];
  return listed.surname.includes(chosen.words.at(-1)) && chosen.words.every((word) => {
    const at = words.indexOf(word);
    if (at >= 0) words.splice(at, 1);
    return at >= 0;
  });
}

/** "Lin Lin" says too little to match on loosely: it is every Lin. */
const sameWord = (words) => new Set(words).size === 1;

// Grade records under one name, classes under another. Checked by hand: in each
// pair both names teach the same courses.
const ALSO_KNOWN_AS = new Map([
  ["mary elizabeth cole", "mary beth cole"],
  ["allison c davis", "allison pitinii pitinii davis"],
]);

/** Tae Hoon Kim is not Tae Eun Kim. A missing middle name rules nothing out. */
function middlesClash(a, b) {
  if (ALSO_KNOWN_AS.get(b.words.join(" ")) === a.words.join(" ")) return false;
  return a.middles.length > 0 && b.middles.length > 0 && !a.middles.some((initial) => b.middles.includes(initial));
}

/**
 * A chosen professor means that person, including only their own sections.
 * The closest kind of match that finds anyone wins, so a namesake never joins
 * someone who is listed by exactly the chosen name. The one exception is a rated
 * professor listed with a middle name, whose namesake is listed without one:
 * the rating says who was meant, so `hasProfile` keeps them.
 */
export function filterInstructorCourses(entries, name, samePerson = () => false, hasProfile = () => false) {
  const merged = mergeCourses(entries);
  const taughtBy = (matches) => merged.map((entry) => ({ ...entry,
    sections: entry.sections.filter((section) => instructorsOf(section).some(matches)),
  })).filter((entry) => entry.sections.length > 0);

  const chosen = nameParts(name);
  const isExact = (person) => normalizeSearch(person.name) === normalizeSearch(name);
  // The same person can be listed under a second spelling, with one address.
  const emails = new Set(merged.flatMap((entry) => entry.sections.flatMap(instructorsOf))
    .filter((person) => person.email && isExact(person)).map((person) => person.email));
  const kinds = [
    (person) => isExact(person) || emails.has(person.email) || hasProfile(person, name),
    (person) => sameSurnameAndWords(nameParts(person.name), chosen),
    // RateMyProfessors says Satya, Ohio State says Satyanarayana.
    (person) => samePerson(person.name, name) && !middlesClash(nameParts(person.name), chosen),
    // Surname first, or a surname added since: "Miller Seth", "Molly Rampe Thomas".
    (person) => instructorMatches(person.name, name) && !sameWord(chosen.words),
  ];
  let primary = [];
  for (const matches of kinds) {
    primary = taughtBy(matches);
    if (primary.length) break;
  }
  return { primary, related: [], reason: "instructor" };
}

export function rankCourses(entries, rawQuery) {
  const parsed = parseQuery(rawQuery);
  const merged = mergeCourses(entries);
  if (!parsed.tokens.length) return merged;
  return merged
    .map((entry) => ({ entry, score: scoreCourse(entry, parsed) }))
    .sort((a, b) => b.score - a.score || String(a.entry.course.catalogNumber ?? "").localeCompare(String(b.entry.course.catalogNumber ?? "")))
    .map((x) => x.entry);
}
