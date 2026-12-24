// In plain English: Your saved schedule (the Schedule tab): adding and removing sections, storing them in this
// browser, spotting time conflicts, and making the share link.

import { datesOverlap, distinctMeetings, formatWhen, meetingDates, formatPlace, instructorsOf, sectionTimes } from "./format.js";
import { toMinutes } from "./filters.js";
import { linkedTo, seatsFor, seatsTerm, unreachable } from "./seats.js";

export const SCHEDULE_STORAGE_KEY = "finder.schedule.v1";
const DAY_KEYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const MAX_SHARED_SECTIONS = 24;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function scheduleKey(item) {
  return `${item?.term ?? ""}:${item?.section?.classNumber ?? ""}`;
}

function validItem(item) {
  return item && typeof item === "object"
    && String(item.term ?? "").length > 0
    && String(item.section?.classNumber ?? "").length > 0
    && String(item.course?.subject ?? "").length > 0
    && String(item.course?.catalogNumber ?? "").length > 0;
}

export function addScheduleItem(items, item) {
  if (!validItem(item)) return [...items];
  const key = scheduleKey(item);
  return [...items.filter((old) => scheduleKey(old) !== key), item];
}

export function removeScheduleItem(items, term, classNumber) {
  const key = `${term}:${classNumber}`;
  return items.filter((item) => scheduleKey(item) !== key);
}

export function isScheduled(items, term, classNumber) {
  const key = `${term}:${classNumber}`;
  return items.some((item) => scheduleKey(item) === key);
}

/**
 * What a saved item signs you up for beyond its own section: what it comes
 * with, the partner picked for it, and whatever that partner brings, as a
 * recitation with a lab brings the lab as well as the lecture.
 */
export function linkedPartsOf(item) {
  const parts = [...(item.included ?? []), ...(item.choice ? [item.choice, ...(item.choice.brings ?? [])] : [])];
  const seen = new Set([String(item.section.classNumber)]);
  return parts.filter((part) => {
    const number = String(part.section.classNumber);
    return !seen.has(number) && seen.add(number);
  });
}

function numbersIn(items) {
  return new Set(items.flatMap((item) => [item, ...linkedPartsOf(item)]).map((part) => String(part.section.classNumber)));
}

/** Saved sections that need another one, such as a recitation, when none of those is saved: [number, its ways in]. */
function withoutWayIn(items, term) {
  const numbers = numbersIn(items);
  return [...numbers].map((number) => [number, linkedTo(number, term)?.enrolledBy ?? []])
    .filter(([, ways]) => ways.length && !ways.some((way) => numbers.has(String(way))));
}

/** Sections the saved ones come with that are not saved: not listed, not loaded, or kept from an older visit. */
function unsavedParts(items, term) {
  const numbers = numbersIn(items);
  return [...new Set([...numbers].flatMap((number) => linkedTo(number, term)?.enrolls ?? []))]
    .filter((number) => !numbers.has(String(number)));
}

/**
 * The saved item that signs you up for this section, or null: the section
 * itself first, or else one it comes with. A recitation brings its lecture, so that
 * lecture is saved too.
 */
export function savedWith(items, term, classNumber) {
  const wanted = String(classNumber);
  const inTerm = items.filter((item) => String(item.term) === String(term));
  return inTerm.find((item) => String(item.section.classNumber) === wanted)
    ?? inTerm.find((item) => linkedPartsOf(item).some((part) => String(part.section.classNumber) === wanted)) ?? null;
}

/**
 * Does saving `item` take the place of `old`? Yes when both are the same kind of
 * section of one course and bring the same lecture, which has one seat per student.
 * Only for a save the student made: a refresh or a link must not drop anything.
 */
export function switchesFrom(old, item) {
  const term = String(item.term);
  if (String(old.term) !== term) return false;
  // A lab with one way in is signed up for through it. With several, nothing is sure.
  const wayOf = (one) => (one.choices?.length ? one : one.choice ?? one);
  const next = wayOf(item);
  const to = next.section.classNumber;
  const lectures = linkedTo(to, term)?.enrolls ?? [];
  // A saved lecture gives way through the recitation picked for it.
  const way = lectures.map(String).includes(String(old.section.classNumber)) ? old.choice ?? old : wayOf(old);
  if (way.section.component !== next.section.component || courseCode(way) !== courseCode(next)) return false;
  const from = way.section.classNumber;
  const shared = (linkedTo(from, term)?.enrolls ?? []).filter((number) => lectures.includes(number));
  // More students in the two than in the lecture means some take both at once.
  const count = (number) => seatsFor(number, term)?.enrolled ?? 0;
  return shared.length > 0 && !shared.some((number) => seatsFor(number, term) && count(from) + count(to) > count(number));
}

/**
 * Add an item, dropping a saved section it already brings along. Not one with a
 * different partner picked for it, which would go without the student asking.
 */
export function mergeScheduleItem(items, item) {
  const brought = new Set(linkedPartsOf(item).map((part) => String(part.section.classNumber)));
  const pickLost = (old) => old.choice && ![item, ...linkedPartsOf(item)]
    .some((part) => String(part.section.classNumber) === String(old.choice.section.classNumber));
  return addScheduleItem(items.filter((old) => String(old.term) !== String(item.term)
    || !brought.has(String(old.section.classNumber)) || pickLost(old)), item);
}

/**
 * The class numbers a link carries. A chosen recitation stands for its lecture
 * as well, and a lecture alone would ask the reader to choose again.
 */
export function shareIds(items, term) {
  return items
    .filter((item) => String(item.term) === String(term))
    .map((item) => String((item.choice ?? item).section.classNumber));
}

export function scheduleIds(items, term) {
  return items
    .filter((item) => String(item.term) === String(term))
    .map((item) => String(item.section.classNumber));
}

export function formatPlan(ids) {
  return [...new Set((ids ?? []).map(String).filter((id) => /^\d{1,8}$/.test(id)))]
    .slice(0, MAX_SHARED_SECTIONS)
    .join(",");
}

export function parsePlan(raw) {
  return formatPlan(String(raw ?? "").split(",")).split(",").filter(Boolean);
}

// Storage is read inside the try, not as a default argument: a browser that
// blocks it throws on the property itself, which used to stop the whole page.
export function loadSchedule(storage) {
  try {
    const parsed = JSON.parse((storage ?? globalThis.localStorage)?.getItem(SCHEDULE_STORAGE_KEY) ?? "null");
    if (parsed?.version !== 1 || !Array.isArray(parsed.items)) return [];
    return parsed.items.filter(validItem).slice(0, 100);
  } catch {
    return [];
  }
}

/** False when the browser refused, so the schedule lasts only for this visit. */
export function saveSchedule(items, storage) {
  try {
    (storage ?? globalThis.localStorage)?.setItem(SCHEDULE_STORAGE_KEY, JSON.stringify({ version: 1, items: items.filter(validItem) }));
    return true;
  } catch {
    return false;
  }
}

function ranges(item) {
  const found = [];
  const sections = [item, ...linkedPartsOf(item)].map((part) => part.section);
  for (const section of sections) for (const meeting of distinctMeetings(section)) {
    const start = toMinutes(meeting.startTime);
    if (start == null) continue;
    const end = toMinutes(meeting.endTime) ?? start + 55;
    for (const day of DAY_KEYS) {
      if (meeting[day]) found.push({ day, start, end, ...meetingDates(meeting, section), classNumber: String(section.classNumber) });
    }
  }
  return found;
}

/** Every pair that overlaps on at least one day. Adjacent classes do not conflict. */
export function scheduleConflicts(items) {
  const conflicts = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (String(items[i].term) !== String(items[j].term)) continue;
      const overlaps = [];
      for (const a of ranges(items[i])) {
        for (const b of ranges(items[j])) {
          // Two saved items can share a lecture, which is not a clash with itself.
          if (a.classNumber === b.classNumber) continue;
          if (a.day === b.day && a.start < b.end && b.start < a.end && datesOverlap(a, b)) overlaps.push(a.day);
        }
      }
      const days = [...new Set(overlaps)];
      if (days.length) conflicts.push({ a: items[i], b: items[j], days });
    }
  }
  return conflicts;
}

export function scheduleEntries(items, term) {
  const entries = new Map();
  for (const item of items.filter((candidate) => String(candidate.term) === String(term))) {
    const parts = [
      { course: item.course, section: item.section },
      ...linkedPartsOf(item),
    ];
    for (const part of parts) {
      const key = `${part.course.subject}:${part.course.catalogNumber}`;
      if (!entries.has(key)) entries.set(key, { course: part.course, sections: [] });
      if (!entries.get(key).sections.some((section) => String(section.classNumber) === String(part.section.classNumber))) {
        entries.get(key).sections.push(part.section);
      }
    }
  }
  return [...entries.values()];
}

function courseCode(item) {
  return `${item.course.subject} ${item.course.catalogNumber}`;
}

function conflictText(conflict) {
  const days = conflict.days.map((day) => day[0].toUpperCase() + day.slice(1, 3)).join(", ");
  return `${courseCode(conflict.a)} and ${courseCode(conflict.b)} overlap on ${days}.`;
}

export function renderSchedule(items, term, { calendar, onRemove, onClear, onShare, onChoose, onGenerate, onExport, friends = null, unlisted = () => false }) {
  const current = items.filter((item) => String(item.term) === String(term));
  const wrap = el("section", "plan");

  const head = el("header", "plan-head");
  const heading = el("div");
  heading.append(el("p", "eyebrow", "My schedule"));
  heading.append(el("h2", "plan-title", `${current.length} selected section${current.length === 1 ? "" : "s"}`));
  head.append(heading);

  const actions = el("div", "plan-actions");
  if (onGenerate) {
    const generate = el("button", "plan-action plan-generate", "Build schedule");
    generate.type = "button";
    generate.addEventListener("click", onGenerate);
    actions.append(generate);
  }
  const share = el("button", "plan-action", "Share");
  share.type = "button";
  share.disabled = !current.length;
  share.addEventListener("click", onShare);
  actions.append(share);
  if (onExport) {
    const exportButton = el("button", "plan-action", "Add to calendar");
    exportButton.type = "button";
    exportButton.disabled = !current.length;
    exportButton.title = "Download an .ics file for Google Calendar, Apple Calendar or Outlook";
    exportButton.addEventListener("click", onExport);
    actions.append(exportButton);
  }
  const clear = el("button", "plan-action", "Clear");
  clear.type = "button";
  clear.disabled = !current.length;
  clear.addEventListener("click", onClear);
  actions.append(clear);
  head.append(actions);
  wrap.append(head);

  if (!current.length) {
    wrap.append(el("p", "plan-empty", "Open a section from any search and press Save."));
    if (friends) wrap.append(friends);
    return wrap;
  }

  const needsChoice = current.filter((item) => item.choices?.length && !item.choice);
  if (needsChoice.length) {
    const notice = el("section", "plan-needs");
    notice.setAttribute("role", "alert");
    notice.append(el("p", "eyebrow", "Required linked sections"));
    for (const item of needsChoice) {
      const group = el("div", "plan-choice");
      group.append(el("p", null, `${courseCode(item)} section ${item.section.classNumber} needs one of these:`));
      const options = el("div", "plan-choice-options");
      for (const part of item.choices) {
        // Every time it signs you up for, its own and those of a lab it brings.
        const times = (section) => [`${section.component ?? "Section"} ${section.classNumber}`,
          distinctMeetings(section).map(formatWhen).join(", ") || "No set time"].join(" · ");
        const label = [part, ...(part.brings ?? [])].map((one) => times(one.section)).join(" + ");
        const button = el("button", "plan-choice-button", label);
        button.type = "button";
        button.addEventListener("click", () => onChoose(item, part));
        options.append(button);
      }
      group.append(options);
      notice.append(group);
    }
    wrap.append(notice);
  }

  const conflicts = scheduleConflicts(current);
  const unsaved = unsavedParts(current, term);
  // Those with their choices listed above are asked about there.
  const asked = new Set(needsChoice.map((item) => String(item.section.classNumber)));
  const needing = withoutWayIn(current, term).filter(([number]) => !asked.has(number));
  if (conflicts.length) {
    const alert = el("section", "plan-conflicts");
    alert.setAttribute("role", "alert");
    alert.append(el("p", "eyebrow", `${conflicts.length} time conflict${conflicts.length === 1 ? "" : "s"}`));
    const list = el("ul");
    for (const conflict of conflicts) list.append(el("li", null, conflictText(conflict)));
    alert.append(list);
    wrap.append(alert);
  } else {
    const ok = needsChoice.length ? "No time conflicts so far. Pick the sections above to be sure."
      // The links between lectures and labs are in the seat file.
      : !seatsTerm(term) || unsaved.length || needing.length ? "No time conflicts between the sections shown."
      : "No time conflicts.";
    wrap.append(el("p", "plan-ok", ok));
  }
  const say = (numbers, rest) => {
    if (!numbers.length) return;
    wrap.append(el("p", "plan-missing", `You also get section${numbers.length === 1 ? "" : "s"} ${numbers.join(", ")}, not shown here. ${rest}`));
  };
  // Trying again only helps when Ohio State has not said it does not list it.
  say(unsaved.filter((number) => !unlisted(number)), "Press Schedule to try loading what is missing.");
  const gone = unsaved.filter((number) => unlisted(number));
  say(gone, `Ohio State's class search does not list ${gone.length === 1 ? "it, so check its time" : "them, so check their times"} before you register.`);
  for (const [number, ways] of needing) {
    const some = `${ways.slice(0, 6).join(", ")}${ways.length > 6 ? ` and ${ways.length - 6} more` : ""}`;
    wrap.append(el("p", "plan-missing", `Section ${number} also needs ${ways.length === 1 ? "section" : "one of"} ${some}, not shown here. ${
      ways.every((way) => unlisted(way)) ? "Ohio State's class search does not list " + (ways.length === 1 ? "it" : "them") + ", so check before you register."
        : "Press Schedule to try loading what is missing."}`));
  }

  if (friends) wrap.append(friends);
  // Hidden while friends are on, whose calendar has these classes too.
  const week = el("div", "plan-week");
  week.append(calendar(scheduleEntries(current, term), term));
  wrap.append(week);

  const list = el("ul", "plan-list");
  for (const item of current) {
    const row = el("li", "plan-item");
    row.dataset.classNumber = String(item.section.classNumber);
    const summary = el("button", "plan-open");
    summary.type = "button";
    summary.dataset.classNumber = String(item.section.classNumber);
    summary.append(el("strong", null, courseCode(item)));
    summary.append(el("span", null, `Section ${item.section.classNumber}`));
    const times = el("span", "plan-times");
    const meetings = distinctMeetings(item.section);
    if (!meetings.length) times.append(el("span", null, "No set time"));
    for (const meeting of meetings) times.append(el("span", null, `${formatWhen(meeting)} · ${formatPlace(meeting, item.section)}`));
    const included = linkedPartsOf(item);
    if (included.length) {
      times.append(el("span", "plan-included", `Includes section${included.length === 1 ? "" : "s"} ${included.map((part) => part.section.classNumber).join(", ")}`));
      for (const part of included) times.append(el("span", null, sectionTimes(part.section)));
    }
    summary.append(times);
    // The lecture a recitation brings has the professor. The recitation's own
    // TA is often not named.
    const people = [...new Set([item.section, ...included.map((part) => part.section)]
      .flatMap(instructorsOf).map((person) => person.name))].join(" & ");
    if (people) summary.append(el("span", null, people));
    // Seats in the one that signs you up, which is the pick when there is one.
    const way = (item.choice ?? item).section.classNumber;
    const seats = seatsFor(way, term);
    if (seats) {
      const full = unreachable(way, term) || seats.full;
      const status = full
        ? `Full · ${seats.enrolled}/${seats.limit}`
        : `${seats.limit - seats.enrolled} seat${seats.limit - seats.enrolled === 1 ? "" : "s"} left`;
      summary.append(el("span", full ? "plan-seats is-full" : "plan-seats", status));
    }
    row.append(summary);
    const remove = el("button", "plan-remove", "Remove");
    remove.type = "button";
    remove.dataset.removeClass = String(item.section.classNumber);
    remove.setAttribute("aria-label", `Remove ${courseCode(item)} section ${item.section.classNumber} from schedule`);
    remove.addEventListener("click", () => onRemove(item));
    row.append(remove);
    list.append(row);
  }
  wrap.append(list);
  return wrap;
}
