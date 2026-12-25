// In plain English: Fills in instructor names OSU left blank, using a saved lookup of OSU's public directory.
// Those matches are labeled and expire after a while.
//
// Dated, term-scoped assignments recovered from OSU's public surname search.
// A unique instructor identity in recent OSU listings is required by the job.
import { instructorMatches } from "./search-index.js";

let snapshot = null;
let loading = null;
// Matched once, when a term's classes come out (new-term.yml). Autumn's come out
// in spring, so a match has to last from then until that term is over.
const MAX_AGE_MS = 300 * 24 * 60 * 60 * 1000;

export async function loadInstructorAssignments(url = "data/instructors.json") {
  if (snapshot) return snapshot;
  loading ??= (async () => {
    const response = await fetch(url, { signal: AbortSignal.timeout?.(12000) });
    if (!response.ok) throw new Error(`instructors ${response.status}`);
    const value = await response.json();
    if (value?.version !== 1 || !value.terms) throw new Error("Invalid instructor snapshot");
    snapshot = value;
    return value;
  })().catch((error) => { loading = null; throw error; });
  return loading;
}

function fresh(record, now = Date.now()) {
  const age = now - Date.parse(record?.checkedAt);
  return Number.isFinite(age) && age >= -60000 && age <= MAX_AGE_MS;
}

export function recoveredInstructors(course, section, term, now = Date.now()) {
  const record = snapshot?.terms?.[String(term)]?.[course?.subject];
  if (!fresh(record, now)) return [];
  const row = record.sections?.[String(section?.classNumber)];
  // Class numbers are reused across terms; additionally require the exact
  // subject/catalog pair before applying a name to a live section.
  if (!row || String(row.catalogNumber) !== String(course?.catalogNumber)) return [];
  return (row.people ?? []).filter((person) => typeof person.name === "string" && person.name.trim())
    .map((person) => ({
      displayName: person.name, email: person.email || null, role: "PI",
      source: "peoplesoft", checkedAt: record.checkedAt,
    }));
}

// The normal API cannot find these sections by name either. Resolve matching
// course codes through the API, then let the ordinary instructor filter verify
// each section after its assignment has been applied.
export function recoveredCoursesFor(query, term, now = Date.now()) {
  if (!String(query ?? "").trim() || /\d/.test(query)) return [];
  const codes = new Set();
  for (const [subject, record] of Object.entries(snapshot?.terms?.[String(term)] ?? {})) {
    if (!fresh(record, now)) continue;
    for (const row of Object.values(record.sections ?? {})) {
      if ((row.people ?? []).some((p) => instructorMatches(p.name, query))) {
        codes.add(`${subject} ${row.catalogNumber}`);
      }
    }
  }
  return [...codes];
}

export function assignmentNote(person) {
  if (person.source !== "peoplesoft" || !person.checkedAt) return "";
  const date = person.checkedAt.slice(0, 10);
  return `OSU surname match, checked ${date}. The public class search returned this section for this instructor's last name; this was the only matching identity in recent listings for the subject. Confirm the assignment with Ohio State.`;
}

export function recoveredPeople(term, now = Date.now()) {
  const people = new Map();
  for (const record of Object.values(snapshot?.terms?.[String(term)] ?? {})) {
    if (!fresh(record, now)) continue;
    for (const row of Object.values(record.sections ?? {})) {
      for (const person of row.people ?? []) people.set(person.email || person.name, person);
    }
  }
  return [...people.values()];
}
