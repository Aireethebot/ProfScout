// In plain English: The schedule planner's brain. Given the courses you want, it tries combinations of sections,
// throws out ones that clash or break your limits, and ranks the rest by your priorities.
//
// Automatic schedule generation. This module owns no DOM and performs no
// fetches: app.js supplies complete course entries and the snapshots already
// loaded for the selected term.

import { datesOverlap, instructorsOf, isOnlineMeeting, meetingDates } from "./format.js";
import { toMinutes } from "./filters.js";

const DAY_KEYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

export const DEFAULT_GENERATOR_WEIGHTS = {
  seats: 1,
  rating: 1,
  lateStart: 1,
  earlyEnd: 1,
  compactGaps: 1,
};

export const INSTRUCTION_MODES = ["inPerson", "hybrid", "distance", "arranged"];

function clamp(value, min = 0, max = 100) {
  return Math.min(max, Math.max(min, value));
}

function sectionRanges(section) {
  const found = [];
  for (const meeting of section?.meetings ?? []) {
    const start = toMinutes(meeting.startTime);
    if (start == null) continue;
    const end = toMinutes(meeting.endTime) ?? start + 55;
    for (const day of DAY_KEYS) {
      if (meeting[day]) found.push({ day, start, end, ...meetingDates(meeting, section), classNumber: String(section.classNumber) });
    }
  }
  return found;
}

function overlaps(a, b) {
  return a.day === b.day && a.start < b.end && b.start < a.end && datesOverlap(a, b);
}

function hasConflict(left, right) {
  return left.some((a) => right.some((b) => overlaps(a, b)));
}

function hasInternalConflict(ranges) {
  for (let i = 0; i < ranges.length; i++) {
    for (let j = i + 1; j < ranges.length; j++) {
      if (ranges[i].classNumber !== ranges[j].classNumber && overlaps(ranges[i], ranges[j])) return true;
    }
  }
  return false;
}

function uniqueSections(sections) {
  return [...new Map(sections.map((section) => [String(section.classNumber), section])).values()];
}

export function packageKey(sections) {
  return sections.map((section) => String(section.classNumber)).sort().join(",");
}

export function instructionModeOf(section) {
  const mode = String(section?.instructionMode ?? "").toLowerCase();
  if (mode.includes("hybrid") || mode.includes("enhanced")) return "hybrid";
  if (mode.includes("distance") || mode.includes("online")) return "distance";
  const meetings = section?.meetings ?? [];
  if (meetings.length && meetings.every(isOnlineMeeting)) return "distance";
  if (mode.includes("person") || meetings.length) return "inPerson";
  return "arranged";
}

/**
 * Expand one course into complete registration packages.
 *
 * Barrett's relationship is directional: a child enrolls in every parent in
 * `enrolls`, while each parent requires one child from `enrolledBy`. Starting
 * from every section and repeatedly satisfying both rules handles a child that
 * belongs to two parents without guessing from component labels or times.
 *
 * Barrett leaves many courses unlinked. A lab of one of those is not the whole
 * course, so only packages with the course's main component are kept, and
 * `alsoOffers` names what the student may still have to add. Which lab goes
 * with which lecture is unknown there, so none is picked for them. `unmatched`
 * names the components of the packages left out, and `leftOut` those of them a
 * package already has, so other choices of it exist.
 */
export function expandCoursePackages(entry, term, linkedFor) {
  const sections = entry?.sections ?? [];
  const byNumber = new Map(sections.map((section) => [String(section.classNumber), section]));
  const links = new Map();
  const missing = new Set();

  for (const number of byNumber.keys()) {
    const linked = linkedFor(number, term);
    const row = {
      enrolls: (linked?.enrolls ?? []).map(String),
      enrolledBy: (linked?.enrolledBy ?? []).map(String),
    };
    links.set(number, row);
    for (const partner of [...row.enrolls, ...row.enrolledBy]) if (!byNumber.has(partner)) missing.add(partner);
  }

  const complete = new Map();
  const seenStates = new Set();

  function walk(selected) {
    const key = [...selected].sort().join(",");
    if (seenStates.has(key)) return;
    seenStates.add(key);

    // Selecting a child may require one or several parent sections.
    for (const number of [...selected]) {
      for (const parent of links.get(number)?.enrolls ?? []) {
        if (!byNumber.has(parent)) return;
        if (!selected.has(parent)) return walk(new Set([...selected, parent]));
      }
    }

    // Every selected parent needs one of its listed children. Branch rather
    // than choosing the first, since those alternatives are the schedules.
    for (const number of [...selected]) {
      const choices = links.get(number)?.enrolledBy ?? [];
      if (!choices.length || choices.some((child) => selected.has(child))) continue;
      for (const child of choices) if (byNumber.has(child)) walk(new Set([...selected, child]));
      return;
    }

    const members = uniqueSections([...selected].map((number) => byNumber.get(number)).filter(Boolean));
    complete.set(packageKey(members), { course: entry.course, sections: members });
  }

  for (const number of byNumber.keys()) walk(new Set([number]));

  const main = entry?.course?.component;
  const has = (pkg, component) => pkg.sections.some((section) => section.component === component);
  const offersMain = sections.some((section) => section.component === main);
  const unlinked = sections.filter((section) => {
    const row = links.get(String(section.classNumber));
    return !row.enrolls.length && !row.enrolledBy.length;
  });
  const componentsOf = (from) => [...new Set(from.map((section) => section.component).filter(Boolean))];
  // A few courses are listed under their recitation, and a lecture there can be
  // one that has none.
  const loneLecture = (pkg) => pkg.sections.length === 1 && pkg.sections[0].component === "Lecture" && unlinked.includes(pkg.sections[0]);
  const whole = (pkg) => !offersMain || has(pkg, main) || loneLecture(pkg);
  const all = [...complete.values()];
  const unmatched = componentsOf(all.filter((pkg) => !whole(pkg)).flatMap((pkg) => pkg.sections));
  const packages = all.filter(whole).map((pkg) => {
    // Nothing is known about a lone unlinked section, so anything else may go with it.
    const alone = pkg.sections.length === 1 && unlinked.includes(pkg.sections[0]);
    return {
      ...pkg,
      alsoOffers: componentsOf(alone ? sections : unlinked).filter((component) => !has(pkg, component)),
      leftOut: unmatched.filter((component) => has(pkg, component)),
    };
  });
  return { packages, missing: [...missing].sort(), unmatched };
}

function knownAverage(values) {
  const known = values.filter((value) => Number.isFinite(value));
  return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
}

/** Add ranges and ranking evidence to a registration package. */
export function describePackage(pkg, term, { seatsFor, ratingFor }) {
  const sections = uniqueSections(pkg.sections ?? []);
  const ranges = sections.flatMap(sectionRanges);
  const seatCounts = sections.map((section) => {
    const seats = seatsFor(section.classNumber, term);
    return seats ? Math.max(0, seats.limit - seats.enrolled) : null;
  }).filter(Number.isFinite);
  const hasFull = sections.some((section) => seatsFor(section.classNumber, term)?.full === true);

  const people = new Map();
  for (const section of sections) {
    for (const person of instructorsOf(section)) {
      const key = person.email || person.name;
      if (key && !people.has(key)) people.set(key, person);
    }
  }

  const ratings = [];
  for (const person of people.values()) {
    const rating = ratingFor(person);
    if (rating && rating.numRatings >= 5 && Number.isFinite(Number(rating.avgRating))) {
      ratings.push(Number(rating.avgRating));
    }
  }

  return {
    ...pkg,
    sections,
    ranges,
    minSeats: seatCounts.length === sections.length ? Math.min(...seatCounts) : null,
    hasFull,
    rating: knownAverage(ratings),
    modes: [...new Set(sections.map(instructionModeOf))],
  };
}

/** The minutes between classes in one week, over all of its days. */
function weekGaps(ranges) {
  const byDay = new Map();
  for (const range of [...ranges].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const day = byDay.get(range.day);
    if (!day) byDay.set(range.day, { until: range.end, gaps: 0 });
    else {
      day.gaps += Math.max(0, range.start - day.until);
      day.until = Math.max(day.until, range.end);
    }
  }
  return [...byDay.values()].reduce((sum, day) => sum + day.gaps, 0);
}

const DAY_MS = 86400000;
const dayNumbers = new Map();
/** An ISO day as a count of days, kept, since the same few dates are asked for thousands of times. */
function dayNumber(iso) {
  if (!dayNumbers.has(iso)) dayNumbers.set(iso, Date.parse(iso) / DAY_MS);
  return dayNumbers.get(iso);
}

/** The gaps of the worst week, when some classes start or end partway. Null when they all run the same dates. */
function halfTermGaps(ranges) {
  if (ranges.every(({ from, to }) => from === ranges[0].from && to === ranges[0].to)) return null;
  const spans = ranges.map((range) => ({ range, from: range.from ? dayNumber(range.from) : -Infinity, to: range.to ? dayNumber(range.to) : Infinity }));
  // The week only changes when a class starts or the day after one ends.
  const changes = [...new Set(spans.flatMap(({ from, to }) => [from, to + 1]))].sort((a, b) => a - b);
  let worst = null;
  for (let i = 0; i + 1 < changes.length; i++) {
    // A few days between the halves of a term are not a week anyone has.
    if (changes[i + 1] - changes[i] < 7) continue;
    const week = spans.filter(({ from, to }) => from <= changes[i] && to >= changes[i + 1] - 1).map(({ range }) => range);
    worst = Math.max(worst ?? 0, weekGaps(week));
  }
  return worst;
}

function scheduleShape(packages) {
  const ranges = packages.flatMap((pkg) => pkg.ranges);
  const byDay = new Map();
  for (const range of ranges) {
    if (!byDay.has(range.day)) byDay.set(range.day, []);
    byDay.get(range.day).push(range);
  }

  let gaps = 0;
  let starts = 0;
  let ends = 0;
  for (const day of byDay.values()) {
    day.sort((a, b) => a.start - b.start || a.end - b.end);
    starts += day[0].start;
    ends += Math.max(...day.map((range) => range.end));
    let until = day[0].end;
    for (const range of day.slice(1)) {
      if (range.start > until) gaps += range.start - until;
      until = Math.max(until, range.end);
    }
  }

  const days = byDay.size;
  return {
    ranges,
    days,
    gaps: halfTermGaps(ranges) ?? gaps,
    averageStart: days ? starts / days : null,
    averageEnd: days ? ends / days : null,
  };
}

export function scoreCombination(packages, weights = DEFAULT_GENERATOR_WEIGHTS) {
  const shape = scheduleShape(packages);
  const minSeats = packages.every((pkg) => Number.isFinite(pkg.minSeats))
    ? Math.min(...packages.map((pkg) => pkg.minSeats)) : null;
  const rating = knownAverage(packages.map((pkg) => pkg.rating));

  const factors = {
    seats: minSeats == null ? null : clamp(minSeats * 10),
    rating: rating == null ? null : clamp((rating - 1) * 25),
    lateStart: shape.averageStart == null ? null : clamp((shape.averageStart - 420) / 6.6),
    earlyEnd: shape.averageEnd == null ? null : clamp((1320 - shape.averageEnd) / 7.2),
    compactGaps: clamp(100 - shape.gaps / 4.8),
  };

  let points = 0;
  let totalWeight = 0;
  for (const [key, value] of Object.entries(factors)) {
    const weight = Math.max(0, Number(weights[key]) || 0);
    if (value == null || weight === 0) continue;
    points += value * weight;
    totalWeight += weight;
  }

  return {
    score: totalWeight ? points / totalWeight : 0,
    metrics: { minSeats, rating, ...shape },
    factors,
  };
}

/**
 * Pick one package per course, rejecting time conflicts and busy periods.
 * The limit is a safety valve for pathological catalogues and is reported to
 * the caller rather than silently presenting a partial search as exhaustive.
 */
export function generateSchedules(coursePackages, {
  busy = [], weights = DEFAULT_GENERATOR_WEIGHTS, maxResults = 25, maxVisited = 100000,
  excludeFull = true, earliest = null, latest = null, allowedModes = INSTRUCTION_MODES,
  pins = {},
} = {}) {
  const busyRanges = busy.flatMap((block) => (block.days ?? []).map((day) => ({ day, start: block.start, end: block.end })));
  const allowed = new Set(allowedModes);
  const blockedGroups = [];
  const prepared = coursePackages.map((group) => {
    const removed = { full: 0, internal: 0, time: 0, busy: 0, mode: 0, pin: 0 };
    // A pin on something no longer offered still blocks the course. Otherwise
    // the pinned choice is the only one in play, so its own reason is the reason.
    const wantedPin = pins[group.key];
    const pinOffered = Boolean(wantedPin) && (group.packages ?? []).some((pkg) => packageKey(pkg.sections) === wantedPin);
    // For a course the time limits rule out: the latest any choice starts its
    // day and the earliest any choice ends it, so the note can say what to allow.
    let bestStart = null;
    let bestEnd = null;
    const packages = (group.packages ?? []).filter((pkg) => {
      if (wantedPin && packageKey(pkg.sections) !== wantedPin) { if (!pinOffered) removed.pin += 1; return false; }
      if (excludeFull && (pkg.hasFull || pkg.minSeats === 0)) { removed.full += 1; return false; }
      if (hasInternalConflict(pkg.ranges)) { removed.internal += 1; return false; }
      if (pkg.ranges.length) {
        const first = Math.min(...pkg.ranges.map((range) => range.start));
        const last = Math.max(...pkg.ranges.map((range) => range.end));
        if (bestStart == null || first > bestStart) bestStart = first;
        if (bestEnd == null || last < bestEnd) bestEnd = last;
      }
      if (Number.isFinite(earliest) && pkg.ranges.some((range) => range.start < earliest)) { removed.time += 1; return false; }
      if (Number.isFinite(latest) && pkg.ranges.some((range) => range.end > latest)) { removed.time += 1; return false; }
      if (pkg.modes?.some((mode) => !allowed.has(mode))) { removed.mode += 1; return false; }
      if (hasConflict(pkg.ranges, busyRanges)) { removed.busy += 1; return false; }
      return true;
    });
    if (!packages.length) blockedGroups.push({ key: group.key, pinned: pinOffered, label: group.label ?? group.key, unmatched: group.unmatched ?? [], total: group.packages?.length ?? 0, removed,
      latestStart: bestStart, earliestEnd: bestEnd, earliest, latest });
    // Best first, so a search that has to stop early has seen the good ones.
    const own = new Map(packages.map((pkg) => [pkg, scoreCombination([pkg], weights).score]));
    packages.sort((a, b) => own.get(b) - own.get(a));
    return { ...group, packages };
  }).sort((a, b) => a.packages.length - b.packages.length);

  if (prepared.some((group) => !group.packages.length)) {
    return { results: [], visited: 0, truncated: false, diagnostics: { blockedGroups, conflicts: [] } };
  }

  const results = [];
  let visited = 0;
  let truncated = false;

  function keep(packages) {
    const scored = scoreCombination(packages, weights);
    // Most of a long search lands here. Sorting each one in, only to cut it off
    // again, froze the page for seconds.
    if (results.length === maxResults * 8 && scored.score < results.at(-1).score) return;
    const key = packages.map((pkg) => packageKey(pkg.sections)).sort().join("|");
    // Put in its place, after any equal one. Sorting the whole list again for
    // each of thousands of tied schedules froze the page too.
    let low = 0;
    let high = results.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const other = results[middle];
      if ((other.score - scored.score || key.localeCompare(other.key)) >= 0) low = middle + 1;
      else high = middle;
    }
    if (low >= maxResults * 8) return;
    results.splice(low, 0, { packages: [...packages], ...scored, key });
    if (results.length > maxResults * 8) results.length = maxResults * 8;
  }

  function walk(index, chosen, occupied, width = Infinity) {
    if (visited >= maxVisited) { truncated = true; return; }
    if (index === prepared.length) { keep(chosen); return; }

    for (const pkg of prepared[index].packages.slice(0, width)) {
      visited += 1;
      if (visited > maxVisited) { truncated = true; return; }
      if (hasConflict(pkg.ranges, occupied)) continue;
      walk(index + 1, [...chosen, pkg], [...occupied, ...pkg.ranges], width);
      if (truncated) return;
    }
  }

  walk(0, [], []);
  if (truncated) {
    // Going in order, a search that stops early has only varied its last few
    // courses. Look again at just the best choices of every course, few enough
    // to try them all together.
    const checked = visited;
    let width = 1;
    const widest = Math.max(...prepared.map((group) => group.packages.length));
    while (width < widest && prepared.reduce((size, group) => size * Math.min(group.packages.length, width + 1), 1) <= maxVisited / 2) width += 1;
    visited = 0;
    truncated = false;
    walk(0, [], [], width);
    visited += checked;
    truncated = true;
    const unique = new Map(results.map((result) => [result.key, result]));
    results.splice(0, results.length, ...unique.values());
  }
  const diverse = [];
  const remaining = [...results];
  const signature = (result) => new Map(result.packages.map((pkg) => [pkg.desiredKey ?? `${pkg.course.subject} ${pkg.course.catalogNumber}`, packageKey(pkg.sections)]));
  const differences = (left, right) => {
    const a = signature(left);
    const b = signature(right);
    return [...a].reduce((count, [key, value]) => count + (b.get(key) === value ? 0 : 1), 0);
  };
  while (remaining.length && diverse.length < maxResults) {
    const index = diverse.length === 0 ? 0 : remaining.findIndex((candidate) =>
      diverse.every((picked) => differences(candidate, picked) >= (candidate.packages.length >= 3 ? 2 : 1))
    );
    if (index < 0) break;
    diverse.push(remaining.splice(index, 1)[0]);
  }
  for (const result of remaining) {
    if (diverse.length >= maxResults) break;
    diverse.push(result);
  }
  const explained = results.length || truncated ? {} : explainNoFit(prepared, maxVisited);
  return { results: diverse, visited, truncated, diagnostics: { blockedGroups, ...explained } };
}

const labelOf = (group) => group.label ?? group.key ?? `${group.packages[0].course.subject} ${group.packages[0].course.catalogNumber}`;

/** Can one choice of every course be taken together? Null when that took too long to tell. */
function fitsTogether(groups, limit) {
  let left = limit;
  const walk = (index, occupied) => {
    if (index === groups.length) return true;
    for (const pkg of groups[index].packages) {
      if (left-- <= 0) return null;
      if (hasConflict(pkg.ranges, occupied)) continue;
      const rest = walk(index + 1, [...occupied, ...pkg.ranges]);
      if (rest !== false) return rest;
    }
    return false;
  };
  return walk(0, []);
}

/**
 * Why nothing fits. Two courses are only blamed when no choice of one fits any
 * choice of the other. Counting clashes blamed pairs that do fit. Otherwise
 * `without` names each course the rest would fit without.
 */
function explainNoFit(groups, limit) {
  const conflicts = [];
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) {
      const days = new Set();
      let count = 0;
      const never = groups[i].packages.every((a) => groups[j].packages.every((b) => {
        const shared = a.ranges.filter((range) => hasConflict([range], b.ranges));
        for (const range of shared) days.add(range.day);
        count += 1;
        return shared.length > 0;
      }));
      if (!never) continue;
      const [a, b] = [labelOf(groups[i]), labelOf(groups[j])].sort();
      conflicts.push({ a, b, count, days: [...days].sort() });
    }
  }
  const without = conflicts.length ? []
    : groups.filter((group) => fitsTogether(groups.filter((other) => other !== group), limit)).map(labelOf).sort();
  return { conflicts, without };
}
