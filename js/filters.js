// In plain English: Applies the Filters panel (days, times, ratings, hide full...) to results already on screen.
// Filtering never calls OSU again, so it is instant.
//
// Client-side filtering over results already fetched. No filter triggers a
// network request, so dragging a time slider does not hammer OSU.

import { dayCodes, instructorsOf, isFillerTime, isOnlineMeeting, sectionFlags } from "./format.js";
import { ratingFor, ratingsFailed } from "./ratings.js";
import { seatsFor, unreachable } from "./seats.js";

const DAY_KEYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

export const DEFAULTS = {
  days: [],          // days that must be met; empty means no constraint
  avoid: [],         // days that must not be met
  busy: [],          // {days, start, end} blocks nothing may overlap
  from: "",          // earliest start, as minutes past midnight
  to: "",            // latest end
  rating: "",        // minimum average rating
  hideFull: false,
  hideOnline: false,
  ratedOnly: false,
  hideConsent: false,
  undergradOnly: false,
};

/** "8:00 am" to minutes past midnight. Returns null when unparseable. */
export function toMinutes(text) {
  const match = /^(\d{1,2}):(\d{2})\s*([ap])m?$/i.exec(String(text ?? "").trim());
  if (!match) return null;
  let hour = Number(match[1]) % 12;
  if (match[3].toLowerCase() === "p") hour += 12;
  return hour * 60 + Number(match[2]);
}

/**
 * A busy block from its URL form, "TuTh-575-655". Returns null when unparseable.
 *
 * Minutes past midnight, the same as `from` and `to`, and dashes rather than
 * colons so a shared link does not come out full of %3A.
 */
export function parseBusy(text) {
  const match = /^([A-Za-z]+)-(\d{1,4})-(\d{1,4})$/.exec(String(text ?? "").trim());
  if (!match) return null;
  if (match[1].length % 2) return null;
  const codes = match[1].match(/.{2}/g);

  const wanted = new Set();
  for (const code of codes) {
    const key = DAY_KEYS.find((k) => dayCodes([k]).toLowerCase() === code.toLowerCase());
    if (!key) return null;
    wanted.add(key);
  }
  const days = DAY_KEYS.filter((key) => wanted.has(key));

  const start = Number(match[2]);
  const end = Number(match[3]);
  if (start >= end || end > 1440) return null;
  return { days, start, end };
}

export function formatBusy(block) {
  return `${dayCodes(block.days)}-${block.start}-${block.end}`;
}

/** Half open, so a class that ends exactly when a block starts is not a clash. */
function overlaps(start, end, block) {
  // No end time means the class is only known to be in progress at its start.
  const stop = end > start ? end : start + 1;
  return start < block.end && stop > block.start;
}

function sectionDays(section) {
  const days = new Set();
  for (const meeting of section.meetings ?? []) {
    for (const key of DAY_KEYS) if (meeting[key]) days.add(key);
  }
  return days;
}

/**
 * Does one section survive the filters?
 *
 * Unknown data never fails a filter. A section with no meeting pattern cannot
 * be judged on time or day, and dropping it would hide online and arranged
 * sections from anyone who touched a slider.
 */
function keepSection(section, filters) {
  // Online-ness lives on the meeting, not on the mode.
  if (filters.hideOnline) {
    const meetings = section.meetings ?? [];
    if (meetings.length && meetings.every((m) => isOnlineMeeting(m))) return false;
  }

  // Read through the flags rather than the fields, so a checkbox hides exactly
  // the sections that were carrying the matching chip.
  if (filters.hideConsent || filters.undergradOnly) {
    const keys = sectionFlags(section).map((f) => f.key);
    if (filters.hideConsent && keys.includes("consent")) return false;
    if (filters.undergradOnly && keys.includes("career")) return false;
  }

  if (filters.hideFull) {
    if (seatsFor(section.classNumber, filters.term)?.full) return false;
    // A section with seats nobody can register for is no more use than a full
    // one. The package rule lives in seats.js so the row and the detail pane
    // answer this the same way.
    if (unreachable(section.classNumber, filters.term)) return false;
  }

  const people = instructorsOf(section);
  // A snapshot that never arrived is not a verdict on anybody. Judged against
  // the empty index every instructor reads as unrated, so rated-only emptied
  // the page and the status line blamed the student's own filters. The
  // minimum rating needs no such guard: it already ignores anyone unrated.
  if (filters.ratedOnly && !ratingsFailed() && !people.some((p) => ratingFor(p))) return false;

  if (filters.rating) {
    // Unrated is unknown, not bad. Seeding this at -1 made every unrated
    // instructor fail every threshold, which silently removed most of the
    // catalogue since only about a third are rated, and made this control
    // imply the rated-only checkbox. Judge only instructors we have a rating
    // for; use ratedOnly to exclude the rest.
    const known = people.map((p) => ratingFor(p)).filter(Boolean);
    if (known.length) {
      const best = known.reduce((max, r) => Math.max(max, Number(r.avgRating) || 0), 0);
      if (best < Number(filters.rating)) return false;
    }
  }

  // A section with no meeting pattern has no days to judge, so neither rule
  // applies to it. Online and arranged sections must not vanish either way.
  const meetsOn = sectionDays(section);
  if (meetsOn.size) {
    if (filters.days.length && !filters.days.every((d) => meetsOn.has(d))) return false;
    if (filters.avoid.length && filters.avoid.some((d) => meetsOn.has(d))) return false;
  }

  // A lab and its lecture meet at different hours, so the first meeting listed
  // is not the section's span.
  for (const meeting of section.meetings ?? []) {
    const start = toMinutes(meeting.startTime);
    if (start == null || isFillerTime(meeting)) continue;
    const end = toMinutes(meeting.endTime) ?? start;
    if (filters.from && start < Number(filters.from)) return false;
    if (filters.to && end > Number(filters.to)) return false;
    if (filters.busy.some((b) => b.days.some((d) => meeting[d]) && overlaps(start, end, b))) return false;
  }

  return true;
}

export function isActive(filters) {
  return Boolean(
    filters.days.length || filters.avoid.length || filters.busy.length ||
    filters.from || filters.to || filters.rating ||
    filters.hideFull || filters.hideOnline || filters.ratedOnly ||
    filters.hideConsent || filters.undergradOnly
  );
}

/**
 * Apply filters to ranked entries.
 *
 * Returns the surviving entries plus how much was removed, because hiding
 * things without saying so is how a search quietly lies to you.
 */
export function applyFilters(entries, filters) {
  if (!isActive(filters)) {
    return { entries, hiddenSections: 0, hiddenCourses: 0 };
  }

  let hiddenSections = 0;
  let hiddenCourses = 0;
  const kept = [];

  for (const entry of entries) {
    const sections = entry.sections.filter((s) => keepSection(s, filters));
    hiddenSections += entry.sections.length - sections.length;
    if (!sections.length) { hiddenCourses += 1; continue; }
    kept.push({ course: entry.course, sections });
  }

  return { entries: kept, hiddenSections, hiddenCourses };
}

/**
 * What the filters removed from the piles a view actually draws.
 *
 * The calendar plots the primary pile only, so counting the related one there
 * offers back sections the grid will never draw.
 */
export function hiddenFor(view, primary, related) {
  if (view === "calendar") {
    return { hiddenSections: primary.hiddenSections, hiddenCourses: primary.hiddenCourses };
  }
  return {
    hiddenSections: primary.hiddenSections + related.hiddenSections,
    hiddenCourses: primary.hiddenCourses + related.hiddenCourses,
  };
}
