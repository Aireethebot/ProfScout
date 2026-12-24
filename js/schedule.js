// In plain English: Your saved schedule (the Schedule tab): adding and removing sections, storing them in this
// browser, spotting time conflicts, and making the share link.

import { datesOverlap, distinctMeetings, formatWhen, meetingDates, formatPlace, instructorsOf, sectionTimes } from "./format.js";
import { toMinutes } from "./filters.js";
import { seatsFailed, seatsFor, unreachable } from "./seats.js";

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
 * The saved item that signs you up for this section, or null: the section
 * itself, or one it comes with. A recitation brings its lecture, so that
 * lecture is saved too.
 */
export function savedWith(items, term, classNumber) {
  const wanted = String(classNumber);
  return items.find((item) => String(item.term) === String(term)
    && [item, ...(item.included ?? []), ...(item.choice ? [item.choice] : [])]
      .some((part) => String(part.section.classNumber) === wanted)) ?? null;
}

/** Add an item, dropping a saved section it already brings along. */
export function mergeScheduleItem(items, item) {
  const brought = new Set([...(item.included ?? []), ...(item.choice ? [item.choice] : [])]
    .map((part) => String(part.section.classNumber)));
  return addScheduleItem(items.filter((old) => String(old.term) !== String(item.term)
    || !brought.has(String(old.section.classNumber))), item);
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
  const sections = [
    item.section,
    ...(item.included ?? []).map((part) => part.section),
    ...(item.choice ? [item.choice.section] : []),
  ];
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
      ...(item.included ?? []),
      ...(item.choice ? [item.choice] : []),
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

export function renderSchedule(items, term, { calendar, onRemove, onClear, onShare, onChoose, onGenerate, onExport, friends = null }) {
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
        const meeting = distinctMeetings(part.section)[0];
        const label = [
          `${part.section.component ?? "Section"} ${part.section.classNumber}`,
          meeting ? formatWhen(meeting) : "No set time",
        ].join(" · ");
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
      : seatsFailed(term) ? "No time conflicts between the sections shown."
      : "No time conflicts.";
    wrap.append(el("p", "plan-ok", ok));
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
    const included = [...(item.included ?? []), ...(item.choice ? [item.choice] : [])];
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
    const seats = seatsFor(item.section.classNumber, term);
    if (seats) {
      const full = unreachable(item.section.classNumber, term) || seats.full;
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
