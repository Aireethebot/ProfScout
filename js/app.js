// In plain English: The conductor. It wires every other file together: the search box, filters, list, calendar,
// schedule and planner. When you click or type, this file decides what runs and what gets redrawn.
// It also keeps the address bar in sync, so any screen can be shared as a link.

import { scheduleToIcs, downloadIcs } from "./ics.js";
import { mountThemeToggle } from "./theme.js";
import { fetchTerms, defaultTerm, searchAllPages, GEN_CATEGORIES, ApiError } from "./api.js";
import { exactCourse, filterCourses, filterInstructorCourses } from "./rank.js";
import { initCommandSearch } from "./command-search.js";
import { joinSurname, readStats } from "./search-index.js";
import { refreshGrades, renderResults } from "./render.js";
import { loadRatings, loadRatingCourses, loadFavorites, favoritesFor, favoritesSettled, topRated, ratedCount, ratingFor, ratingsFailed, ratingsLanded, hasProfileNamed, samePerson, surnameKey } from "./ratings.js";
import { gradeLoadState, loadGrades, loadGradeCourse, gradesFailed } from "./grades.js";
import { linkedTo, loadSeats as loadSeatCounts, seatsFor, seatsTerm, seatsUpdated, seatsSectionCount, seatsFailed, withSeatInstructors } from "./seats.js";
import { loadInstructorAssignments, recoveredCoursesFor } from "./instructors.js";
import { loadTrend } from "./trend.js";
import { createFriends, resolveFriend } from "./friends.js";
import { addCourseShare, addReviews, markSaved, renderDetail } from "./detail.js";
import { loadHeadshots } from "./headshots.js";
import { applyFilters, hiddenFor, isActive, parseBusy, formatBusy, DEFAULTS } from "./filters.js";
import { busyLabel } from "./format.js";
import { renderCalendar } from "./calendar.js";
import { formatCoverage, formatLostPages } from "./format.js";
import { loadCourses, courseSuggestions } from "./courses.js";
import {
  FLAG_KEYS, classFromParams, decodeUrl, encodeUrl, hasSection, missOutcome, sameSearch, searchKey,
} from "./deeplink.js";
import { isSortKey, sortEntries, unknownSections } from "./sort.js";
import {
  addScheduleItem, formatPlan, isScheduled, linkedPartsOf, loadSchedule, mergeScheduleItem, parsePlan, removeScheduleItem,
  renderClear, renderSchedule, savedWith, saveSchedule, scheduleEntries, scheduleIds, scheduleKey, shareIds, switchesFrom,
  unlinkedKinds, SCHEDULE_STORAGE_KEY,
} from "./schedule.js";
import {
  DEFAULT_GENERATOR_WEIGHTS, INSTRUCTION_MODES, describePackage, expandCoursePackages, generateSchedules, packageKey,
} from "./generator.js";
import { renderGenerator } from "./generator-render.js";

/** The terms in data/seats.json, newest first. Empty if that file is down too. */
async function savedTerms() {
  const index = await loadSeatCounts().catch(() => null);
  return (index?.terms ?? [])
    .map((t) => ({ code: String(t.term), name: t.termName ?? String(t.term) }))
    .sort((a, b) => b.code.localeCompare(a.code));
}

async function loadSeats(term) {
  const [seats] = await Promise.allSettled([
    loadSeatCounts(term),
    term ? loadInstructorAssignments() : Promise.resolve(),
  ]);
  if (seats.status === "rejected") throw seats.reason;
  return seats.value;
}

const els = {
  app: document.querySelector(".app"),
  form: document.querySelector("#search"),
  rail: document.querySelector("#rail"),
  railToggle: document.querySelector("#rail-toggle"),
  detail: document.querySelector("#detail"),
  detailBody: document.querySelector("#detail-body"),
  detailBack: document.querySelector("#detail-back"),
  filters: document.querySelector("#filters"),
  days: document.querySelector("#f-days"),
  busyDays: document.querySelector("#f-busy-days"),
  busyStart: document.querySelector("#f-busy-start"),
  busyEnd: document.querySelector("#f-busy-end"),
  busyAdd: document.querySelector("#f-busy-add"),
  busyList: document.querySelector("#f-busy-list"),
  busyHint: document.querySelector("#f-busy-hint"),
  sort: document.querySelector("#f-sort"),
  sortNote: document.querySelector("#f-sort-note"),
  gen: document.querySelector("#p-gen"),
  welcome: document.querySelector("#welcome"),
  wStats: document.querySelector("#w-stats"),
  wSub: document.querySelector("#w-sub"),
  wList: document.querySelector("#w-list"),
  viewList: document.querySelector("#view-list"),
  viewCal: document.querySelector("#view-cal"),
  viewSchedule: document.querySelector("#view-schedule"),
  viewPlan: document.querySelector("#view-plan"),
  welcomePlan: document.querySelector("#welcome-plan"),
  scheduleCount: document.querySelector("#schedule-count"),
  clear: document.querySelector("#f-clear"),
  query: document.querySelector("#q"),
  term: document.querySelector("#term"),
  submit: document.querySelector("#go"),
  status: document.querySelector("#status"),
  results: document.querySelector("#results"),
};

let terms = [];
let termsError = "";
// A search refused while the term list was still in flight, held whole, since
// the requirement picker is live in that window too.
let queued = null;
let latestRequest = 0;
// Whether a search is on the wire. Between asking and answering the status line
// is that search's, so a repaint underneath it must not write over the line.
let searching = false;
let inFlightSearch = "";

const VIEWS = ["list", "calendar", "schedule", "generator"];

/**
 * What the page is showing, in one place. The address bar is written from
 * this, not read back off the controls, so it names the search that ran rather
 * than whatever is sitting in the search box.
 *
 * The rail's controls show the filters but are not the record of them: their
 * handlers copy them in here, and everything that filters, counts or writes the
 * URL reads them from here.
 */
const state = {
  // The search last run, or being run: what the URL names, what a term or
  // requirement change and a retry run again, and what Back compares against.
  search: { q: "", person: "", term: "", gen: "" },
  // The filters on the results, in the shape filters.js applies: days, busy
  // blocks, times, rating and the on/off flags, plus the order, `sort`.
  filters: { ...DEFAULTS, sort: "" },
  // list, calendar, schedule or generator.
  view: "list",
  // The class number open in the detail pane. Kept across repaints of the same
  // search, so a filter change or a switch to the calendar does not close a
  // section that is still on screen. Cleared when a new search starts.
  selected: "",
};

// Class number to its section and course, rebuilt on every render. The detail
// pane needs the real objects, not text scraped back out of the DOM.
let sectionIndex = new Map();
let currentEntries = [];
// The unfiltered result of the last search, tagged with the term it was fetched
// for, so changing a filter re-renders rather than refetching, plus the query it
// ran with, since a repaint has to quote that and not whatever is sitting in the
// box by then.
let lastResult = null;
let schedule = loadSchedule();
let scheduleNote = "";
let generator = {
  desired: [],
  preferences: {
    earliest: "", latest: "", excludeFull: true,
    allowedModes: [...INSTRUCTION_MODES], weights: { ...DEFAULT_GENERATOR_WEIGHTS },
  },
  pins: {},
  results: [],
  phase: "idle",
  note: "",
};
let generatorRequest = 0;
// A section named by the URL. Applied on the next paint and then forgotten, so
// changing a filter later does not drag the pane back to it.
let pendingClass = "";
// The link's section was in a term that is gone, where its number meant another class.
let classTermGone = false;
// Metadata shared by all detail panes.
let detailFiles = null;
let courseCodes = null;
let detailVersion = 0;
// A `gen` link built before Ohio State reworded the category it names.
let staleGen = null;

function dayStates() {
  const required = [];
  const avoided = [];
  for (const button of els.days.querySelectorAll(".f-day")) {
    if (button.dataset.state === "require") required.push(button.dataset.day);
    else if (button.dataset.state === "avoid") avoided.push(button.dataset.day);
  }
  return { required, avoided };
}

const DAY_LABELS = {
  monday: "Monday", tuesday: "Tuesday", wednesday: "Wednesday",
  thursday: "Thursday", friday: "Friday",
};

const NEXT_STATE = { any: "require", require: "avoid", avoid: "any" };

/** Tri-state, so one control expresses both "must meet" and "must not meet". */
function setDayState(button, state) {
  button.dataset.state = state;
  const day = DAY_LABELS[button.dataset.day] ?? button.dataset.day;
  const said = state === "require" ? "required" : state === "avoid" ? "avoided" : "any";
  // Deliberately no aria-pressed. It is a boolean and this control has three
  // states, so "required" and "avoided" both came out as pressed=true and the
  // one that mattered was announced as the other. The state lives in the name.
  button.setAttribute("aria-label", `${day}: ${said}`);
}

// Busy blocks are chips in the rail, never clicks on the calendar. A clickable
// grid reads as an invitation to mark the overlaps too, and fitting a week
// around them is what the Plan view's builder is for. Its busy periods are
// these same chips.

const BUSY_HINT = els.busyHint.textContent;

function setBusyDay(button, busy) {
  button.dataset.state = busy ? "busy" : "any";
  button.setAttribute("aria-pressed", String(busy));
}

/** Two ways of writing the same block, "TuTh" and "ThTu", are one chip. */
function uniqueBlocks(blocks) {
  return [...new Map(blocks.map((b) => [formatBusy(b), b])).values()];
}

function renderBusy(blocks) {
  els.busyList.replaceChildren(...uniqueBlocks(blocks).map((block) => {
    const label = busyLabel(block);
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "f-chip";
    chip.dataset.busy = formatBusy(block);
    chip.textContent = label;
    chip.setAttribute("aria-label", `Remove busy time ${label}`);
    const item = document.createElement("li");
    item.append(chip);
    return item;
  }));
}

/** "09:35" from a time field to minutes past midnight. */
function fieldMinutes(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value ?? "");
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function resetBusyFields() {
  for (const button of els.busyDays.querySelectorAll(".f-day")) setBusyDay(button, false);
  els.busyStart.value = "";
  els.busyEnd.value = "";
  els.busyHint.textContent = BUSY_HINT;
}

function addBusy() {
  const days = [...els.busyDays.querySelectorAll('.f-day[data-state="busy"]')].map((b) => b.dataset.day);
  const start = fieldMinutes(els.busyStart.value);
  const end = fieldMinutes(els.busyEnd.value);
  if (!days.length || start == null || end == null || start >= end) {
    els.busyHint.textContent = "Pick at least one day, and a start before the end.";
    return;
  }

  const busy = uniqueBlocks([...state.filters.busy, { days, start, end }]);
  state.filters = { ...state.filters, busy };
  renderBusy(busy);
  resetBusyFields();
  syncUrl();
  paint();
}

/** The filters the rail's controls show right now. */
function filtersFromControls() {
  const data = new FormData(els.filters);
  const { required, avoided } = dayStates();
  return {
    ...DEFAULTS,
    days: required,
    avoid: avoided,
    // The chips are drawn from state, so state is where the blocks are read.
    busy: state.filters.busy,
    from: data.get("from") ?? "",
    to: data.get("to") ?? "",
    rating: els.filters.rating.value,
    hideFull: els.filters.hideFull.checked,
    hideOnline: els.filters.hideOnline.checked,
    ratedOnly: els.filters.ratedOnly.checked,
    hideConsent: els.filters.hideConsent.checked,
    undergradOnly: els.filters.undergradOnly.checked,
    // A select set to a value it has no option for shows nothing at all, so
    // anything but a known order reads as relevance.
    sort: isSortKey(els.sort.value) ? els.sort.value : "",
  };
}

/** Take the rail into state after a control in it changed. */
function captureFilters() {
  state.filters = filtersFromControls();
}

function sortKey() {
  return state.filters.sort;
}

/** Draw the rail's controls from a set of filters. */
function renderFilters(filters) {
  for (const button of els.days.querySelectorAll(".f-day")) {
    const day = button.dataset.day;
    setDayState(button, filters.days.includes(day) ? "require" : filters.avoid.includes(day) ? "avoid" : "any");
  }
  renderBusy(filters.busy);
  els.filters.from.value = filters.from;
  els.filters.to.value = filters.to;
  els.filters.rating.value = filters.rating;
  for (const key of FLAG_KEYS) els.filters[key].checked = Boolean(filters[key]);
  els.sort.value = filters.sort;
}

/**
 * Put back the filters an address names: into state, then onto the rail. The
 * controls are read back once drawn, so a value a control cannot show, an
 * unknown order or a day that is not a button, is dropped rather than kept in
 * state as a filter nobody can see or clear.
 */
function restoreFilters(fromUrl) {
  state.filters = {
    ...DEFAULTS,
    days: fromUrl.days,
    avoid: fromUrl.avoid,
    busy: uniqueBlocks(fromUrl.busy.map(parseBusy).filter(Boolean)),
    from: fromUrl.from,
    to: fromUrl.to,
    rating: fromUrl.rating,
    ...Object.fromEntries(FLAG_KEYS.map((key) => [key, fromUrl[key]])),
    sort: isSortKey(fromUrl.sort) ? fromUrl.sort : "",
  };
  renderFilters(state.filters);
  captureFilters();
}

/**
 * The one way filters come off, so the rail, the status line and the URL can
 * never describe a set that is no longer on screen. Resetting state and drawing
 * the rail from it reaches every control, inside the form or not.
 */
function clearFilters() {
  state.filters = { ...DEFAULTS, sort: "" };
  renderFilters(state.filters);
  // The two busy time fields are a block being written, not a filter yet.
  resetBusyFields();
  syncUrl();
  paint();
}

/**
 * True while the layout is collapsed to one column. Matches the CSS breakpoint,
 * which is the only place the number should really live, so it is read from a
 * media query rather than duplicated as a magic width.
 */
const collapsed = window.matchMedia("(max-width: 64rem)");

function openRail(open) {
  els.app.dataset.rail = open ? "open" : "closed";
  els.railToggle.setAttribute("aria-expanded", String(open));
}

/**
 * Show a section in the detail pane.
 *
 * On desktop the pane sits beside results. Collapsed, it takes over the screen
 * and focus moves with it, otherwise a keyboard user
 * is left on a control that is no longer on screen.
 */
function showDetail(node, { quiet = false } = {}) {
  detailVersion++;
  els.detailBody.replaceChildren(node);
  // A repaint that keeps a section open redraws it where it is. Taking over the
  // screen and moving focus there is for a section the student just picked.
  if (!quiet && collapsed.matches) {
    els.app.dataset.view = "detail";
    els.detail.focus();
  }
}

function resetDetail() {
  detailVersion++;
  els.detailBody.replaceChildren(
    Object.assign(document.createElement("p"), {
      className: "detail-idle",
      textContent: "Pick a section to see the instructor, seats and room.",
    })
  );
}

function genCategory() {
  return els.gen.value || null;
}

function selectView(next) {
  state.view = VIEWS.includes(next) ? next : "list";
  // The schedule builder has its own tab, Plan, beside the saved schedule.
  const tabs = [[els.viewList, "list"], [els.viewCal, "calendar"], [els.viewSchedule, "schedule"], [els.viewPlan, "generator"]];
  for (const [button, name] of tabs) {
    button.classList.toggle("is-on", name === state.view);
    button.setAttribute("aria-pressed", String(name === state.view));
  }
  document.querySelector(".quick-full").hidden = standsAlone();
}

/** The saved schedule and the planner need no search behind them. */
function standsAlone() {
  return state.view === "schedule" || state.view === "generator";
}

function setView(next) {
  // Off the home page is somewhere to come Back from, unlike a change of tab.
  const fromHome = !els.welcome.hidden && (next === "schedule" || next === "generator");
  selectView(next);
  // The saved schedule and the builder stand on their own; the search views
  // with nothing searched fall back to the landing screen.
  if (!standsAlone() && !lastResult) {
    els.results.replaceChildren();
    resetDetail();
    if (els.term.value) showWelcome(els.term.value);
  }
  paint();
  document.querySelector("#centre").scrollTop = 0;
  // A view is part of the entry it was picked on, not a place to go Back to.
  if (fromHome) history.pushState(null, "", location.href);
  syncUrl();
}

/** To the schedule from a button that goes away with the page it was on. */
function openSchedule() {
  setView("schedule");
  els.results.focus({ preventScroll: true });
}

function linkedParts(numbers, entries) {
  const parts = [];
  for (const number of numbers) {
    for (const entry of entries) {
      const section = entry.sections.find((candidate) => String(candidate.classNumber) === String(number));
      if (section) { parts.push({ course: entry.course, section }); break; }
    }
  }
  return parts;
}

/** Everything the last search found, so a filter does not hide a section's own lecture or labs. */
function knownEntries(term) {
  const searched = lastResult?.term === term ? [...lastResult.primary, ...lastResult.related] : [];
  return [...searched, ...currentEntries];
}

/**
 * Every section Ohio State has for a course, or null when that is not known.
 * Only a search for exactly that course, with every page in, has them all: a
 * professor or a class number brings some, and a filter hides some.
 */
function listedFor(course, term) {
  const asked = (state.search?.q ?? "").replace(/\s+/g, "").toUpperCase();
  if (lastResult?.term !== term || lastResult.pagesFailed || state.search.person || state.search.gen
    || asked !== `${course.subject}${course.catalogNumber}`.toUpperCase()) return null;
  return new Set(lastResult.primary
    .filter((entry) => entry.course.subject === course.subject && entry.course.catalogNumber === course.catalogNumber)
    .flatMap((entry) => entry.sections.map((section) => String(section.classNumber))));
}

function scheduleItem(found, term, entries = knownEntries(term), old = null) {
  // The lecture and lab links are in the seat file. When it is missing, or names
  // none for this section, nothing is known, so the ones already saved stay.
  if (old && !linkedTo(found.section.classNumber, term)) {
    return { ...found, term, included: old.included ?? [], choice: old.choice ?? null, choices: old.choices ?? [] };
  }
  const linked = linkedTo(found.section.classNumber, term);
  const included = linkedParts(linked?.enrolls ?? [], entries);
  // Each way in can bring more than this section, so it carries the rest along.
  const alternatives = linkedParts(linked?.enrolledBy ?? [], entries).map((part) => ({
    ...part,
    brings: linkedParts((linkedTo(part.section.classNumber, term)?.enrolls ?? [])
      .filter((number) => String(number) !== String(found.section.classNumber)), entries),
  }));
  // One valid partner is a fact, not a choice. With several, preserve a choice
  // already made but never infer one from a matching clock time, or from being
  // the only one a filter or a failed lookup left to choose from.
  const oldChoice = String(old?.choice?.section?.classNumber ?? "");
  const partners = linked?.enrolledBy.length ?? 0;
  // A pick that is no longer offered is asked about again, never swapped.
  const pickGone = Boolean(oldChoice) && !linked.enrolledBy.map(String).includes(oldChoice);
  const choice = partners === 1 && alternatives.length === 1 && !pickGone
    ? alternatives[0]
    : alternatives.find((part) => String(part.section.classNumber) === oldChoice) ?? null;
  return {
    ...found, term, included, choice,
    choices: partners > 1 || pickGone ? alternatives : [],
  };
}

/** The link Share hands out: the term and the sections, not this search or these filters. */
function planUrl() {
  return encodeUrl({
    term: els.term.value, plan: formatPlan(shareIds(schedule, els.term.value)), view: "schedule",
  }, location.origin + location.pathname);
}

const NOT_STORED = "This browser could not store your schedule change, so it will be gone when you close this page. Use Share on the Schedule tab to keep a copy.";
// Said in the open pane too, which covers the status line on a phone.
let notStored = false;
// Another tab's save replaced a change that was never stored, so it is gone and
// the pane's warning about it is still true until the next edit.
let changeLost = false;
// The status line the warning took the place of. Any newer line forgets it.
let beforeWarning = null;

function warnNotStored(message) {
  const was = beforeWarning ?? { text: els.status.textContent, kind: els.status.dataset.kind };
  setStatus(message, "error");
  beforeWarning = was;
}

/** The schedule is stored after all, so the line comes back as it was. */
function clearNotStored() {
  notStored = false;
  // Only the notice: redrawing the pane resets what is being read in it.
  if (!changeLost) els.detailBody.querySelector(".d-warning")?.remove();
  if (beforeWarning) setStatus(beforeWarning.text, beforeWarning.kind);
}

function storeSchedule() {
  // An edit makes the schedule on screen the student's own answer to the link.
  unopened = null;
  changeLost = false;
  notStored = !keepSchedule();
  if (notStored && !scheduleNote.includes(NOT_STORED)) scheduleNote = `${scheduleNote} ${NOT_STORED}`.trim();
  settleAside(els.term.value);
  els.scheduleCount.textContent = String(scheduleIds(schedule, els.term.value).length);
  // The term too: a refused link's is still in the address.
  writeUrl({ ...urlState(), term: els.term.value, plan: planParam(els.term.value), classNumber: "" });
}

/**
 * Another tab saved. Each tab writes the whole schedule, so one that kept its
 * own old copy would erase what the other added.
 */
function followOtherTab(event) {
  // A null key is the whole of storage being cleared.
  const savedAgain = event.key === SCHEDULE_STORAGE_KEY || event.key === null;
  const asideAgain = event.key === SET_ASIDE_KEY || event.key === null;
  if (state.view === "generator" && plannerTerm && (event.key === PLANNER_KEY(plannerTerm) || event.key === null)) showGenerator();
  if (!savedAgain && !asideAgain) return;
  const term = els.term.value;
  const before = planIds(term);
  // One that could not be stored is only here, so the other tab's do not replace it.
  if (asideAgain) setAside = asideUnsaved ? { ...loadSetAside(), ...setAside } : loadSetAside();
  if (savedAgain) {
    changeLost ||= notStored;
    schedule = loadSchedule();
  }
  // The terms are still loading, and the page draws itself once they are here.
  if (!term) return;
  els.scheduleCount.textContent = String(scheduleIds(schedule, term).length);
  showSavedLink(term);
  if (state.view === "schedule") {
    if (!asideAgain && planIds(term) === before) return;
    writeUrl({ ...urlState(), term, plan: planParam(term), classNumber: "" });
    repaintSchedule(term);
    return;
  }
  // The open section's button would still say Save, and pressing it would remove.
  // Only the button: redrawing the pane resets what is being read in it.
  const button = els.detailBody.querySelector(".d-plan");
  const row = els.results.querySelector(".is-selected");
  if (button && row) markSaved(button, Boolean(savedWith(schedule, lastResult?.term ?? term, row.dataset.classNumber)));
}

/**
 * The saved sections, for the address bar, on the Schedule view only. On every
 * other view a plan in the URL turned a reload into opening a shared schedule.
 */
function planParam(term) {
  if (state.view !== "schedule") return "";
  // Until a shared link has loaded, the address keeps it, so a reload tries it again.
  const link = awaitingShared(term) ? sharedLoad : unopened?.term === String(term) ? unopened : null;
  return formatPlan(link ? link.ids : shareIds(schedule, term));
}

// Saved sections that a shared link or a generated schedule took the place of,
// kept until they are put back or dismissed. Stored, because closing the tab
// is not a decision to throw them away. One slot per term, and a filled slot is
// added to, never replaced: the first thing in it is the student's own work.
const SET_ASIDE_KEY = "profscout.setaside.v1";
let setAside = loadSetAside();

function loadSetAside() {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(SET_ASIDE_KEY) ?? "null") ?? {};
    return Object.fromEntries(Object.entries(saved).filter(([, slot]) => Array.isArray(slot?.items) && slot.items.length));
  } catch { return {}; }
}

/** Has a schedule ever been stored, even one emptied since? Without one, an address may be the only copy. */
function scheduleStored() {
  try { return Boolean(globalThis.localStorage?.getItem(SCHEDULE_STORAGE_KEY)); } catch { return false; }
}

// The browser refused the copy of what was set aside, so the stored schedule is the only one left.
let asideUnsaved = false;

function storeSetAside() {
  try {
    // Removed rather than stored empty, which a full browser can refuse.
    if (Object.keys(setAside).length || !globalThis.localStorage?.removeItem) globalThis.localStorage?.setItem(SET_ASIDE_KEY, JSON.stringify(setAside));
    else globalThis.localStorage.removeItem(SET_ASIDE_KEY);
    asideUnsaved = false;
  } catch { asideUnsaved = true; }
}

/** Store the schedule, but never over the only copy of one that was set aside. False when it was not stored. */
function keepSchedule() {
  if (!asideUnsaved) return saveSchedule(schedule);
  const old = loadSchedule();
  // A smaller schedule can leave the room the copy needs.
  if (saveSchedule(schedule)) storeSetAside();
  if (asideUnsaved) saveSchedule(old);
  return !asideUnsaved;
}

// What took a schedule's place, as class numbers.
const idsIn = (now) => String(now ?? "").split(",").filter(Boolean);
const joinIds = (...lists) => [...new Set(lists.flatMap(idsIn))].join(",");

/** By its own number too: a lecture a link brought is still the link's once a recitation is picked for it. */
const numbersOf = (item) => [shareIds([item], item.term)[0], String(item.section.classNumber)];
const broughtBy = (now, item) => idsIn(now).some((id) => numbersOf(item).includes(id));

// By the number that says the most: a lecture that is still here with another
// recitation is not the one the student chose.
const notBack = (term) => (item) => !savedWith(schedule, term, shareIds([item], term)[0]);

/**
 * Set aside what a link or a generated schedule just took the place of. `before`
 * is what was on the schedule, and `now` keeps what came instead, so it can be
 * told from classes the student saves later.
 */
function keepAside(term, kind, before) {
  const slot = setAside[term];
  const now = planIds(term);
  const made = kind === "plan" ? { made: now } : {};
  // One generated schedule after another is the student trying them out.
  const trying = kind === "plan" && before.every((item) => broughtBy(slot?.made, item));
  if (slot?.kind === "plan" && !trying) {
    // The student chose that schedule, so it is set aside whole, on top of the
    // one it had replaced. The two never come back as one.
    setAside[term] = before.length ? { kind, items: before, now, ...made, under: slot } : { ...slot, kind, now: joinIds(slot.now, now) };
  } else {
    // What an earlier link brought is not the student's. The rest is.
    let kept = slot?.items ?? [];
    for (const item of before) if (!slot || !broughtBy(slot.now, item)) kept = addScheduleItem(kept, item);
    if (!kept.length) return;
    setAside[term] = { ...slot, kind, items: kept, now, ...made };
  }
  storeSetAside();
}

/**
 * Done with the top one, so the one under it is offered next. Unless this one was
 * put back, what replaced it is still on the schedule and replaced that one too.
 */
function nextAside({ under, items, now }, putBack = false) {
  if (!under || putBack) return under;
  // The link can name a class the student had added to that schedule by hand. It is still theirs.
  const own = (items ?? []).filter((item) => !broughtBy(under.now, item)).flatMap(numbersOf);
  return { ...under, now: joinIds(under.now, idsIn(now).filter((id) => !own.includes(id)).join(",")) };
}

function dropAside(term, putBack = false) {
  setAside[term] = nextAside(setAside[term], putBack);
  if (!setAside[term]) delete setAside[term];
  storeSetAside();
}

/** The one to offer: the first with a class that is not on the schedule. */
function offeredAside(term) {
  let slot = setAside[term];
  while (slot && !slot.items?.some(notBack(term))) slot = nextAside(slot);
  return slot;
}

/**
 * Once all of it is back on the schedule there is nothing to offer, and what is
 * there is all the student's. Only when this tab has changed the schedule: a tab
 * that hears of another's set aside before its schedule would think it is all back.
 */
function settleAside(term) {
  // Not while it is the only stored copy.
  if (notStored || !setAside[term]) return;
  const slot = offeredAside(term);
  if (slot === setAside[term]) return;
  if (slot) setAside[term] = slot;
  else delete setAside[term];
  storeSetAside();
}

/** A class saved by hand is the student's, even one a link had brought before. */
function claim(term, item, was = null) {
  for (let slot = setAside[term]; slot; slot = slot.under) {
    // A recitation picked for a lecture belongs to whoever the lecture did.
    if (was && broughtBy(slot.now, was)) continue;
    slot.now = idsIn(slot.now).filter((id) => !numbersOf(item).includes(id)).join(",");
  }
  if (setAside[term]) storeSetAside();
}

const planIds = (term) => formatPlan(shareIds(schedule, term).sort());

/** Redrawing the pane replaces Save, which would drop a keyboard user off the page. */
function keepingSaveFocus(redraw) {
  const had = document.activeElement?.classList?.contains("d-plan");
  redraw();
  if (had) (els.detailBody.querySelector(".d-plan") ?? els.results).focus({ preventScroll: true });
}

// What the status line said before it named a switch.
let beforeSwitch = null;
// The same line in the class pane, since the status line can be scrolled away: { number, text }.
let switchNote = null;

function toggleSchedule(found, term) {
  const number = found.section.classNumber;
  const saved = savedWith(schedule, term, number);
  let switched = "";
  if (beforeSwitch && els.status.textContent === beforeSwitch.shown) setStatus(beforeSwitch.text, beforeSwitch.kind);
  beforeSwitch = null;
  switchNote = null;
  if (saved) schedule = removeScheduleItem(schedule, term, saved.section.classNumber);
  else {
    // A search for a name or a class number can leave out a lecture already saved.
    // Not used for the choices: a list of only the saved ones would hide the rest.
    const item = {
      ...scheduleItem(found, term),
      included: linkedParts(linkedTo(number, term)?.enrolls ?? [], [...knownEntries(term), ...scheduleEntries(schedule, term)]),
    };
    // Saving a recitation takes the place of the one saved for that lecture,
    // whether the lecture or the recitation is what was saved.
    const lectures = item.included.map((part) => String(part.section.classNumber));
    const replaced = schedule.filter((old) => String(old.term) === String(term)
      && (lectures.includes(String(old.section.classNumber)) || switchesFrom(old, item)));
    schedule = mergeScheduleItem(schedule.filter((old) => !replaced.includes(old)), item);
    // A lecture saved alone is still there, so only a recitation or lab is named.
    const left = shareIds(replaced, term).filter((old) => !lectures.includes(old));
    claim(term, savedWith(schedule, term, number) ?? item);
    if (left.length) switched = `Switched from section${left.length === 1 ? "" : "s"} ${left.join(", ")} to ${number}.`;
  }
  if (switched) switchNote = { number: String(number), text: switched };
  scheduleNote = `${scheduleNote} ${switched}`.trim();
  storeSchedule();
  if (state.view === "schedule") keepingSaveFocus(() => paintSchedule(term));
  else {
    const row = els.results.querySelector(`[data-class-number="${number}"]`);
    if (row) keepingSaveFocus(() => applySelection(row));
    if (notStored) warnNotStored(scheduleNote);
    else {
      clearNotStored();
      if (switched && scheduleNote === switched) {
        // In front of what the search said, which may be a warning. The next save puts that back.
        const { textContent: text, dataset: { kind } } = els.status;
        beforeSwitch = { text, kind, shown: `${switched} ${text}`.trim() };
        setStatus(beforeSwitch.shown, kind);
      } else if (scheduleNote) setStatus(scheduleNote, "error");
    }
    scheduleNote = "";
  }
}

/** Not a redraw, which would drop keyboard focus off the button that was pressed. */
function sayOnSchedule(text) {
  if (state.view === "schedule") setStatus(text);
}

function shareSchedule() {
  const url = planUrl().href;
  if (navigator.share) {
    navigator.share({ title: `ProfScout schedule for ${termName(els.term.value)}`, url }).catch(() => {});
  } else if (navigator.clipboard) {
    navigator.clipboard.writeText(url).then(
      () => sayOnSchedule("Schedule link copied."),
      () => sayOnSchedule("Could not copy the schedule link.")
    );
  } else {
    sayOnSchedule("The schedule is encoded in this page's address. Copy it from the address bar.");
  }
}

// Bumped by every schedule refresh, so only the newest one may repaint.
let scheduleRefresh = 0;
// Sections Ohio State answered for and does not list, as "term:number".
const unlisted = new Set();
// The shared schedule still on its way, as { ids, term }, or null.
let sharedLoad = null;
// A shared schedule Ohio State did not answer for, in the same shape. Its link
// stays in the address until the student edits the schedule.
let unopened = null;
const SHARED_LOADING = "Refreshing the shared schedule...";

/** Is a link's schedule still loading for this term? Its term is not known until the term list arrives. */
function awaitingShared(term) {
  return Boolean(sharedLoad) && (!sharedLoad.term || sharedLoad.term === String(term));
}

/**
 * Resolve the small class-number-only form a shared link carries against OSU's
 * live API. Returns a note describing how that went, and how many sections Ohio
 * State did not answer for, which is not the same as no longer offering them.
 *
 * The refresh is many requests long and the student can keep editing while it
 * runs. Only a shared link may add sections (`addMissing`); otherwise a section
 * that is no longer saved by the time the answers land was removed meanwhile,
 * and writing it back would undo that removal.
 */
async function refreshSchedule(ids, term, { addMissing = false } = {}) {
  const wanted = [...new Set(ids.map(String))];
  if (!wanted.length || !term) return { note: "", failed: 0 };
  await loadSeats(term).catch(() => null);

  // A class-number search is allowed to return only that section. Keep the
  // whole response long enough to use a sibling when it is present, but ask
  // for each exact Barrett partner when it is not. Guessing from equal times
  // is unsafe: some courses have several labs at one hour, and some linked
  // components meet at different hours entirely.
  const resolved = new Map();
  async function resolve(number) {
    number = String(number);
    if (resolved.has(number)) return resolved.get(number);
    const result = await searchAllPages({ q: number, term });
    let exact = null;
    for (const course of withSeatInstructors(result.courses, term)) {
      for (const section of course.sections ?? []) {
        const found = { course: course.course, section };
        resolved.set(String(section.classNumber), found);
        if (String(section.classNumber) === number) exact = found;
      }
    }
    resolved.set(number, exact);
    if (exact) unlisted.delete(`${term}:${number}`);
    else if (!result.pagesFailed) unlisted.add(`${term}:${number}`);
    return exact;
  }

  const bases = await Promise.allSettled(wanted.map(resolve));
  const baseByNumber = new Map();
  const unanswered = [];
  bases.forEach((result, index) => {
    if (result.status === "fulfilled" && result.value) baseByNumber.set(wanted[index], result.value);
    if (result.status === "rejected") unanswered.push(wanted[index]);
  });

  // A way in can bring sections of its own, so those are partners too.
  const partnersOf = (number) => {
    const linked = linkedTo(number, term);
    const ways = linked?.enrolledBy ?? [];
    return [...new Set([...(linked?.enrolls ?? []), ...ways, ...ways.flatMap((way) => linkedTo(way, term)?.enrolls ?? [])].map(String))];
  };
  const partnerIds = [...new Set([...baseByNumber.keys()].flatMap(partnersOf))];
  const missingPartners = partnerIds.filter((number) => !resolved.get(String(number)));
  await Promise.allSettled(missingPartners.map(resolve));

  // Half a shared schedule is not the schedule, so nothing is touched.
  if (addMissing && unanswered.length) return { note: "", failed: unanswered.length };
  // Taken here, after the last wait, so a class saved meanwhile is in it.
  const before = schedule;
  // A shared schedule is built on its own. Left in, a section of the student's
  // that pairs with one of the sender's would count as it and keep it out.
  if (addMissing) schedule = schedule.filter((item) => String(item.term) !== String(term) || wanted.includes(String(item.section.classNumber)));

  const missingLinked = new Set();
  const resolvedEntries = [...resolved.values()].filter(Boolean).map((part) => ({
    course: part.course, sections: [part.section],
  }));
  const stillWanted = (number) => addMissing || isScheduled(schedule, term, number);
  for (const [number, found] of baseByNumber) {
    const old = schedule.find((item) => scheduleKey(item) === `${term}:${number}`);
    if (!old && !addMissing) continue;
    // A link naming a recitation and its lecture: the first brought the second.
    if (!old && savedWith(schedule, term, number)) continue;
    const fallbacks = [
      ...(old?.included ?? []),
      ...(old?.choices ?? []),
      ...(old?.choice ? [old.choice] : []),
      ...[...(old?.choices ?? []), old?.choice].flatMap((part) => part?.brings ?? []),
    ].map((part) => ({ course: part.course, sections: [part.section] }));
    schedule = mergeScheduleItem(schedule, scheduleItem(found, term, [...resolvedEntries, ...fallbacks], old));
  }
  // Of what is left: a lecture saved beside its recitation is part of that now,
  // and the others that could have been picked do not matter.
  for (const item of schedule.filter((one) => String(one.term) === String(term))) {
    const number = String(item.section.classNumber);
    // Without its links nothing was looked up for it, so nothing is missing.
    const linked = baseByNumber.has(number) ? linkedTo(number, term) : null;
    if (!linked) continue;
    // Once one is picked, only it and what it brings matter.
    const pick = item.choice?.section.classNumber;
    const wayIn = pick ? [pick, ...(linkedTo(pick, term)?.enrolls ?? [])] : linked.enrolledBy;
    for (const partner of [...(linked.enrolls ?? []), ...(wayIn ?? [])]) {
      if (!resolved.get(String(partner))) missingLinked.add(String(partner));
    }
  }
  // Storing the same classes again and failing loses nothing. A link's are
  // stored by the caller, once what they replace has been set aside.
  if (!addMissing && keepSchedule()) clearNotStored();
  const missed = wanted.filter((number) => !baseByNumber.has(number) && !unanswered.includes(number) && stillWanted(number));
  const notes = [];
  if (unanswered.length) notes.push(`Ohio State did not answer for section${unanswered.length === 1 ? "" : "s"} ${unanswered.join(", ")}. Try again in a moment.`);
  if (missed.length) notes.push(`Could not refresh section${missed.length === 1 ? "" : "s"} ${missed.join(", ")}; ${missed.length === 1 ? "it" : "they"} may no longer be offered this term.`);
  if (seatsFailed(term)) notes.push("The file that links lectures to labs and recitations did not load, so those could not be checked. Try again in a moment.");
  if (notStored) notes.push(NOT_STORED);
  // Trying again helps with one that did not load, not with one that is not listed.
  const notListed = [...missingLinked].filter((number) => unlisted.has(`${term}:${number}`));
  const notLoaded = [...missingLinked].filter((number) => !notListed.includes(number));
  if (notLoaded.length) notes.push(`Could not load linked section${notLoaded.length === 1 ? "" : "s"} ${notLoaded.join(", ")}.`);
  if (notListed.length) notes.push(`Ohio State does not list linked section${notListed.length === 1 ? "" : "s"} ${notListed.join(", ")}.`);
  return { note: notes.join(" ") || "Schedule and linked sections refreshed from Ohio State.", failed: unanswered.length, before };
}

/**
 * Whether a refresh that just finished may still draw the schedule. A newer
 * refresh, another view or another term means the student has moved on, and
 * painting would pull them back to a view the toggles no longer name.
 */
function refreshStillCurrent(request, term) {
  return request === scheduleRefresh && state.view === "schedule" && els.term.value === term;
}

/**
 * A bar above the schedule that puts back the sections something else took the
 * place of. After a link they can also be added to what it brought. A generated
 * schedule already covers the same courses, so there they only come back instead of it.
 */
function offerRestore(term) {
  const slot = offeredAside(term);
  if (!slot) return;
  const { items, kind, now } = slot;
  const missing = notBack(term);
  const back = items.filter(missing);
  const bar = document.createElement("p");
  bar.className = "plan-restore";
  const n = back.length;
  bar.append(`This ${kind === "link" ? "link" : "schedule"} replaced your ${n} saved section${n === 1 ? "" : "s"} for this term. `);
  const button = (text, act) => {
    const made = document.createElement("button");
    made.type = "button";
    made.className = "plan-action";
    made.textContent = text;
    made.addEventListener("click", () => { setAside[term] = slot; act(); paintSchedule(term); els.results.focus(); });
    bar.append(made, " ");
  };
  const putBack = (replace) => {
    // Only what took their place goes. A class saved by hand since stays.
    if (replace) schedule = schedule.filter((item) => String(item.term) !== String(term) || !broughtBy(now, item));
    for (const item of items) {
      if (!missing(item)) continue;
      // The same lecture with a newer pick: the old pick comes back beside it.
      const { choice, ...lecture } = item;
      const newer = choice && schedule.find((other) => scheduleKey(other) === scheduleKey(item))?.choice;
      schedule = mergeScheduleItem(schedule, newer
        ? { ...choice, term: item.term, included: [{ course: lecture.course, section: lecture.section }, ...(choice.brings ?? [])] } : item);
    }
    dropAside(term, replace);
    storeSchedule();
    // Those classes are stored nowhere else, so the copy stays until they are.
    if (notStored && !asideUnsaved) { setAside[term] = slot; storeSetAside(); }
  };
  button("Put my old schedule back", () => putBack(true));
  if (kind === "link") button(`Add my ${n} to this one`, () => putBack(false));
  button("Dismiss", () => {
    dropAside(term);
    // It was kept out of storage to protect what was just let go.
    if (notStored) storeSchedule();
  });
  els.results.prepend(bar);
}

// Every section of a saved class's course, as "term:number", or the lookup on its way.
const courseSections = new Map();
const sectionsOf = (term) => ({ section }) => {
  const known = courseSections.get(`${term}:${section.classNumber}`);
  return Array.isArray(known) ? known : null;
};

/** Look up the whole course of each class. Rejects if one was not answered, once the others have been. */
async function loadCourseSections(classes, term) {
  // A lecture and its lab are one course, so they share one lookup.
  const asked = new Map();
  const lookUp = (code) => {
    if (!asked.has(code)) asked.set(code, searchAllPages({ q: code, term }));
    return asked.get(code);
  };
  const answers = await Promise.allSettled(classes.map(({ course, section }) => {
    const key = `${term}:${section.classNumber}`;
    if (!courseSections.has(key)) {
      const code = `${course.subject} ${course.catalogNumber}`;
      courseSections.set(key, lookUp(code).then(({ courses, pagesFailed }) => {
        if (pagesFailed) throw new Error(`${code} was not answered in full`);
        const listed = courses.filter((entry) => `${entry.course.subject} ${entry.course.catalogNumber}` === code);
        // Undergraduates and graduates can have listings of their own, and a long course comes in pieces.
        const own = listed.find((entry) => entry.sections.some((one) => String(one.classNumber) === String(section.classNumber)));
        courseSections.set(key, listed.filter((entry) => !own || entry.course.academicCareer === own.course.academicCareer)
          .flatMap((entry) => entry.sections));
      }).catch((error) => { courseSections.delete(key); throw error; }));
    }
    return courseSections.get(key);
  }));
  const failed = answers.find(({ status }) => status === "rejected");
  if (failed) throw failed.reason;
}

/** Say whether the week is clear once the courses are known. Only that line changes. */
function checkClear(term) {
  if (!seatsTerm(term)) return;
  const classes = schedule.filter((item) => String(item.term) === String(term)).flatMap((item) => [item, ...linkedPartsOf(item)]);
  if (!unlinkedKinds(classes, term, sectionsOf(term)).unknown) return;
  loadCourseSections(classes, term).catch((error) => console.warn("courses not checked", error)).then(() => {
    if (state.view !== "schedule" || els.term.value !== term) return;
    els.results.querySelector(".plan-clear")?.replaceWith(renderClear(schedule, term, sectionsOf(term)));
  });
}

const friends = createFriends({
  termName,
  async resolve(ids, term, known = []) {
    await loadSeats(term);
    // Without this file a recitation's lecture would be left out unsaid.
    if (seatsFailed(term)) throw new Error("linked sections could not be checked");
    const answer = await resolveFriend(ids, async (number) => {
      const have = known.find((part) => String(part.section.classNumber) === number);
      if (have) return have;
      const { courses, pagesFailed } = await searchAllPages({ q: number, term });
      for (const course of courses) {
        const section = course.sections?.find((candidate) => String(candidate.classNumber) === number);
        if (section) return { course: course.course, section };
      }
      if (pagesFailed) throw new Error(`class ${number} could not be checked`);
      return null;
    }, (number) => linkedTo(number, term));
    if (!seatsTerm(term)) return { ...answer, unlinked: [], unchecked: true };
    await loadCourseSections(answer.classes, term);
    const { kinds } = unlinkedKinds(answer.classes, term, sectionsOf(term));
    return { ...answer, unlinked: kinds.map(([code]) => code), unchecked: false };
  },
});

/** A way back to the button in use after a redraw, as when a refresh lands under a keyboard user, or null. */
function planFocus() {
  const at = document.activeElement;
  if (!els.results.contains(at)) return null;
  const { classNumber, removeClass } = at.dataset;
  const kind = removeClass ? `[data-remove-class="${removeClass}"]`
    : [".plan-open", ".cal-item"].map((one) => `${one}[data-class-number="${classNumber}"]`)
      .concat(".cal-day", ".cal-scroll", ".plan-choice-button", ".plan-action").find((one) => at.matches(one));
  if (!kind) return null;
  // A class has one block a day, all alike, so which of them it was counts too.
  // Its words can change, as when its seats arrive, but then its number tells it.
  const alike = () => [...els.results.querySelectorAll(kind)].filter((one) => classNumber || removeClass || kind === ".cal-scroll" || one.textContent === text);
  const text = at.textContent;
  const place = alike().indexOf(at);
  return () => alike()[place]?.focus({ preventScroll: true });
}

/** Draw the schedule again under the student. The class they have open stays open, and focus on Save stays there. */
function repaintSchedule(term) {
  const open = els.results.querySelector(".is-selected")?.dataset.classNumber;
  const wasDetail = els.app.dataset.view === "detail";
  keepingSaveFocus(() => {
    paintSchedule(term);
    if (open) keepSelection(open, wasDetail);
  });
}

/** The day a phone shows of the week, by its name. A redraw starts on Monday again. */
const shownDay = () => els.results.querySelector('.cal-day[aria-pressed="true"]')?.textContent;
const showDay = (name) => [...els.results.querySelectorAll(".cal-day")].find((button) => button.textContent === name)?.click();

function paintSchedule(term = els.term.value) {
  state.view = "schedule";
  els.welcome.hidden = true;
  const entries = scheduleEntries(schedule, term);
  currentEntries = entries;
  sectionIndex = new Map(entries.flatMap((entry) => entry.sections.map((section) => [
    String(section.classNumber), { section, course: entry.course },
  ])));
  // The panel moves into the new drawing as it is, which drops focus on the way.
  const typing = friends.node.contains(document.activeElement) ? document.activeElement : null;
  const refocus = typing ? null : planFocus();
  const day = els.results.querySelector(".plan-week") && shownDay();
  els.results.replaceChildren(renderSchedule(schedule, term, {
    calendar: renderCalendar,
    friends: friends.node,
    unlisted: (number) => unlisted.has(`${term}:${number}`),
    sectionsOf: sectionsOf(term),
    seatsNote: seatsDated(term),
    onRemove: (item) => {
      schedule = removeScheduleItem(schedule, item.term, item.section.classNumber);
      storeSchedule();
      resetDetail();
      paintSchedule(term);
      els.results.focus();
    },
    onClear: () => {
      schedule = schedule.filter((item) => String(item.term) !== String(term));
      storeSchedule();
      resetDetail();
      paintSchedule(term);
      els.results.focus();
    },
    onChoose: (item, choice) => {
      schedule = mergeScheduleItem(schedule, { ...item, choice });
      claim(term, { ...item, choice }, item);
      storeSchedule();
      paintSchedule(term);
      els.results.focus();
    },
    onShare: shareSchedule,
    onExport: () => {
      const text = scheduleToIcs(scheduleEntries(schedule, term).flatMap((entry) => entry.sections.map((section) => ({ course: entry.course, section }))));
      if (text) { downloadIcs(text, `profscout-${term}.ics`); sayOnSchedule("Calendar file made."); }
      else { scheduleNote = "None of these sections has a set meeting time to export."; paintSchedule(term); }
    },
    onGenerate: () => {
      setView("generator");
      els.results.focus();
    },
  }));
  checkClear(term);
  friends.update({
    term,
    mine: entries.flatMap(({ course, sections }) => sections.map((section) => ({ course, section }))),
    week: els.results.querySelector(".plan-week"),
  });
  if (typing?.isConnected) typing.focus({ preventScroll: true });
  else if (typing?.dataset.key) friends.focusKey(typing.dataset.key);
  if (setAside[term]) offerRestore(term);
  if (day) showDay(day);
  refocus?.();
  resetDetail();
  els.app.dataset.view = "results";
  setStatus(scheduleNote || (awaitingShared(term) && !termsError ? SHARED_LOADING : ""));
  scheduleNote = "";
}

const COURSE_CODE = /^([A-Za-z]{2,8})\s*(\d{3,4}(?:\.\d+)?[A-Za-z]*)$/;

function normalizeCourseCode(raw) {
  const match = COURSE_CODE.exec(readStats(raw).trim());
  return match ? `${match[1].toUpperCase()} ${match[2].toUpperCase()}` : "";
}

async function generatorSuggestions(raw) {
  if (!String(raw ?? "").trim()) return [];
  await loadCourses();
  return courseSuggestions(els.term.value, raw);
}

async function addDesiredCourse(raw) {
  let choice = typeof raw === "object" && raw ? raw : null;
  if (!choice) {
    const code = normalizeCourseCode(raw);
    if (!code) {
      generator.note = "Type part of a course number or title, then choose a course.";
      generator.phase = "error";
      generator.draft = typeof raw === "string" ? raw : "";
      showGenerator();
      return false;
    }
    try {
      const suggestions = await generatorSuggestions(code);
      choice = suggestions.find((candidate) => candidate.key === code || candidate.code === code) ?? null;
    } catch {
      generator.note = "Could not load the course list. Try again.";
      generator.phase = "error";
      generator.draft = typeof raw === "string" ? raw : "";
      showGenerator();
      return false;
    }
  }
  if (!choice) {
    generator.note = "Choose an offered course from the suggestions.";
    generator.phase = "error";
    generator.draft = typeof raw === "string" ? raw : "";
    showGenerator();
    return false;
  }
  if (!generator.desired.some((candidate) => candidate.key === choice.key)) generator.desired.push(choice);
  const box = els.results.querySelector("#gen-course");
  if (box) box.value = "";
  dropResults();
  generator.note = "";
  showGenerator();
  return true;
}

function removeDesiredCourse(key) {
  generator.desired = generator.desired.filter((candidate) => candidate.key !== key);
  delete generator.pins[key];
  dropResults();
  generator.note = "";
  paintGenerator();
}

async function packagesForExactCourse(code, term) {
  const result = await searchAllPages({ q: code, term });
  let entry = exactCourse(result.courses, code);
  if (!entry) return { code, packages: [], missingCourse: true, missingLinked: [] };
  entry = withSeatInstructors([entry], term)[0];

  // An exact course search normally carries every sibling section. If the API
  // omits a linked partner, resolve that class number exactly before refusing
  // to generate incomplete registration packages.
  let expanded = expandCoursePackages(entry, term, linkedTo);
  // Partners whose lookup failed, so nobody knows whether they are offered.
  let unresolved = [];
  if (expanded.missing.length) {
    const pulled = await Promise.allSettled(expanded.missing.map((number) => searchAllPages({ q: number, term })));
    const additions = [];
    unresolved = expanded.missing.filter((_, index) =>
      pulled[index].status !== "fulfilled" || pulled[index].value.pagesFailed > 0);
    pulled.forEach((answer, index) => {
      if (answer.status !== "fulfilled") return;
      const wanted = expanded.missing[index];
      for (const found of answer.value.courses ?? []) {
        const section = (found.sections ?? []).find((candidate) => String(candidate.classNumber) === String(wanted));
        if (section) additions.push(section);
      }
    });
    entry = { ...entry, sections: [...entry.sections, ...additions] };
    expanded = expandCoursePackages(entry, term, linkedTo);
    // Barrett keeps rows for sections Ohio State does not offer. When Ohio State
    // answered and does not list one, nobody can register for it, so it only
    // costs the packages that need it, which expandCoursePackages already omits.
    unresolved = unresolved.filter((number) => expanded.missing.includes(number));
  }

  return {
    code,
    packages: expanded.packages.map((pkg) => describePackage(pkg, term, { seatsFor, ratingFor })),
    unmatched: expanded.unmatched,
    missingCourse: false,
    missingLinked: unresolved,
    // A result page that failed may have carried sections of this course.
    partial: (result.pagesFailed ?? 0) > 0,
  };
}

async function coursePackages(choice, term) {
  const variants = await Promise.all(choice.codes.map((code) => packagesForExactCourse(code, term)));
  const packages = variants.flatMap((variant) => variant.packages).map((pkg) => ({
    ...pkg,
    desiredKey: choice.key,
    desiredLabel: choice.family ? `${choice.code} (any version)` : choice.code,
    packageKey: packageKey(pkg.sections),
  }));
  return {
    key: choice.key,
    label: choice.family ? `${choice.code} (any version)` : choice.code,
    course: packages[0]?.course,
    packages,
    unmatched: [...new Set(variants.flatMap((variant) => variant.unmatched ?? []))],
    missingCourse: variants.every((variant) => variant.missingCourse),
    missingLinked: choice.family && packages.length
      ? []
      : [...new Set(variants.flatMap((variant) => variant.missingLinked))],
    partial: variants.some((variant) => variant.partial),
  };
}

// One desired course's packages, kept per term for the life of the page. A pin
// or a preference change only re-ranks, so it should not cost another round of
// requests for every course already read. Only a complete answer is kept: a
// load that failed, or came back missing a course, a linked section or a
// result page, is dropped so the next run asks again.
const packageCache = new Map();

function cachedCoursePackages(choice, term) {
  const key = `${term}|${choice.key}|${(choice.codes ?? []).join(",")}`;
  if (!packageCache.has(key)) {
    const pending = coursePackages(choice, term).then((group) => {
      if (group.missingCourse || group.missingLinked.length || group.partial) packageCache.delete(key);
      return group;
    }, (error) => {
      packageCache.delete(key);
      throw error;
    });
    packageCache.set(key, pending);
  }
  return packageCache.get(key);
}

const sentence = (parts) => {
  const text = [parts.slice(0, -1).join(", "), parts.at(-1)].filter(Boolean).join(" and ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

function generatorFailureNote(diagnostics) {
  const blocked = diagnostics?.blockedGroups?.[0];
  if (blocked) {
    const { full, ...limits } = blocked.removed;
    const [top, count] = Object.entries(limits).sort((a, b) => b[1] - a[1])[0];
    // "Full" only when that is the whole story. Otherwise the limit is what the
    // student can change.
    const limited = Object.keys(limits).filter((key) => limits[key]);
    const reason = limited.length > 1 ? "mixed" : count ? top : full ? "full" : "unknown";
    const every = blocked.pinned ? "the choice you pinned" : full ? "every choice that still has seats" : "every choice";
    const unmatched = blocked.unmatched?.join(" and ");
    const messages = {
      full: blocked.pinned ? "the choice you pinned is full"
        : unmatched ? `every choice ProfScout can match up is full. It also has ${unmatched} sections that Ohio State's data does not link to the rest, so check those yourself`
        : "all of its registration choices are full",
      internal: "its linked sections overlap each other",
      time: `${every} falls outside your time limits`,
      busy: `${every} overlaps one of your busy times`,
      mode: `${every} uses an instruction mode you turned off`,
      mixed: `none of its choices${full ? " that still have seats" : ""} fits everything you set. ${sentence(limited.map((key) => ({
        internal: "some have linked sections that overlap each other",
        time: "some fall outside your time limits",
        busy: "some overlap one of your busy times",
        mode: "some use an instruction mode you turned off",
      })[key]))}`,
      pin: "the choice you pinned is no longer available here. Unpin it above to see the others",
      unknown: "it has no complete registration choices",
    };
    let hint = "";
    if (reason === "time") {
      const clock = (m) => { const h = Math.floor(m / 60); const mm = String(m % 60).padStart(2, "0"); return `${((h + 11) % 12) + 1}:${mm}${h < 12 ? "a" : "p"}`; };
      // Both, when both limits are in the way: following one alone would not help.
      if (Number.isFinite(blocked.earliest) && blocked.latestStart != null && blocked.latestStart < blocked.earliest) {
        hint += ` Its latest choice starts at ${clock(blocked.latestStart)}, so set "No class before" to ${clock(blocked.latestStart)} or earlier.`;
      }
      if (Number.isFinite(blocked.latest) && blocked.earliestEnd != null && blocked.earliestEnd > blocked.latest) {
        hint += ` Its earliest choice ends at ${clock(blocked.earliestEnd)}, so set "No class after" to ${clock(blocked.earliestEnd)} or later.`;
      }
    }
    return `${blocked.label} cannot be scheduled because ${messages[reason]}.${hint}`;
  }
  const pinned = Object.keys(generator.pins).length > 0;
  const tries = `Try another course${pinned ? ", unpin one," : ""} or widen your limits.`;
  const conflict = diagnostics?.conflicts?.[0];
  if (conflict) {
    return `Every choice of ${conflict.a} that meets your limits overlaps every choice of ${conflict.b}. ${tries}`;
  }
  const without = diagnostics?.without ?? [];
  if (without.length) {
    return `These courses do not all fit together. The rest fit if you leave out ${without.length > 1 ? `${without.slice(0, -1).join(", ")} or ` : ""}${without.at(-1)}. ${tries}`;
  }
  return "No conflict-free schedule fits these courses and constraints. Try widening the time window, allowing full classes, or changing a busy period.";
}

/** Limits no schedule could meet, caught before asking Ohio State anything. */
function impossibleLimits({ earliest, latest, allowedModes }) {
  const from = fieldMinutes(earliest);
  const to = fieldMinutes(latest);
  if (from != null && to != null && from >= to) return "\"No class before\" has to be earlier than \"No class after\".";
  if (!allowedModes?.length) return "Pick at least one instruction mode.";
  return "";
}

const busyKey = () => state.filters.busy.map(formatBusy).sort().join("|");

/**
 * The courses or the limits changed, so results on screen or on their way
 * answer an older question. Returns whether there were any.
 */
function dropResults() {
  const had = generator.results.length > 0 || generator.phase === "loading";
  generator.place = null;
  generatorRequest += 1;
  generator.results = [];
  generator.phase = "idle";
  generator.note = had ? CHANGED_NOTE : "";
  return had;
}

/** Draw the planner if it is on screen. Finishing must not pull anyone back to it. */
function showGenerator() {
  if (state.view === "generator") paintGenerator();
}

/** On a phone the form fills the screen, so what Generate made is brought into view when it is below. */
function showOutcome() {
  const outcome = els.results.querySelector(".gen-note");
  const centre = document.querySelector("#centre");
  if (state.view !== "generator" || !outcome || !centre.clientHeight) return;
  const below = outcome.getBoundingClientRect().top - centre.getBoundingClientRect().top;
  // Enough showing to see that there are schedules, not just the line that counts them.
  if (below > centre.clientHeight * 0.6) centre.scrollTop += below - 16;
}

async function runGenerator(preferences) {
  generator.preferences = preferences;
  const impossible = impossibleLimits(preferences);
  if (impossible) {
    dropResults();
    generator.phase = "error";
    generator.note = impossible;
    paintGenerator();
    return;
  }
  generator.busy = busyKey();
  generator.place = { focus: plannerFocus(), top: document.querySelector("#centre").scrollTop };
  generator.phase = "loading";
  generator.note = `Reading sections for ${generator.desired.length} courses…`;
  generator.results = [];
  paintGenerator();

  const request = ++generatorRequest;
  const term = els.term.value;
  try {
    await Promise.all([
      loadSeats(term),
      loadRatings().catch(() => null),
    ]);
    const groups = await Promise.all(generator.desired.map((choice) => cachedCoursePackages(choice, term)));
    if (request !== generatorRequest) return;
    // The term moved on while this ran, and these class numbers mean something
    // else there.
    if (els.term.value !== term) { dropResults(); return; }

    const missing = groups.filter((group) => group.missingCourse).map((group) => group.label);
    const incomplete = groups.filter((group) => group.missingLinked.length);
    if (missing.length || incomplete.length) {
      const notes = [];
      if (missing.length) notes.push(`Not offered: ${missing.join(", ")}.`);
      if (incomplete.length) notes.push(`Ohio State did not answer for every lab or recitation in ${incomplete.map((group) => group.label).join(", ")}. Try again in a moment.`);
      generator.phase = "error";
      generator.note = notes.join(" ");
      showGenerator();
      return;
    }

    const generated = generateSchedules(groups, {
      busy: state.filters.busy,
      weights: preferences.weights,
      earliest: fieldMinutes(preferences.earliest),
      latest: fieldMinutes(preferences.latest),
      excludeFull: preferences.excludeFull,
      allowedModes: preferences.allowedModes,
      pins: generator.pins,
    });
    generator.results = generated.results;
    generator.phase = "ready";
    const suffix = generated.truncated ? " There are too many combinations to check every one, so these are the best of the ones checked." : "";
    generator.note = generated.results.length
      ? `${generated.results.length === 1 ? "1 conflict-free schedule" : `${generated.results.length} best conflict-free schedules`} after ${generated.visited.toLocaleString()} checks.${suffix}`
      : generatorFailureNote(generated.diagnostics) + (generated.truncated ? suffix : "");
    showGenerator();
  } catch (error) {
    if (request !== generatorRequest) return;
    generator.phase = "error";
    generator.note = error instanceof ApiError ? error.message : "Could not generate schedules. Try again.";
    showGenerator();
  }
}

function useGeneratedSchedule(result, term = els.term.value) {
  const before = schedule.filter((item) => String(item.term) === String(term));
  schedule = schedule.filter((item) => String(item.term) !== String(term));
  for (const pkg of result.packages) {
    const base = [...pkg.sections].sort((a, b) =>
      (linkedTo(b.classNumber, term)?.enrolls.length ?? 0) - (linkedTo(a.classNumber, term)?.enrolls.length ?? 0)
    )[0];
    const included = pkg.sections
      .filter((section) => String(section.classNumber) !== String(base.classNumber))
      .map((section) => ({ course: pkg.course, section }));
    schedule = addScheduleItem(schedule, { term, course: pkg.course, section: base, included });
  }
  if ((before.length || setAside[term]) && formatPlan(shareIds(before, term).sort()) !== planIds(term)) keepAside(term, "plan", before);
  const unsure = result.packages.filter((pkg) => pkg.alsoOffers?.length).map((pkg) => `${pkg.course.subject} ${pkg.course.catalogNumber}`);
  scheduleNote = `Using generated schedule with ${result.packages.length} courses.${unsure.length ? ` Check if you need to add a lab or other section for ${unsure.join(", ")}.` : ""}`;
  storeSchedule();
  setView("schedule");
  // The top of the schedule carries its title, Share and any clash.
  els.results.focus({ preventScroll: true });
}

function unpinCourse(key) {
  delete generator.pins[key];
  dropResults();
  paintGenerator();
}

function toggleGeneratorPin(pkg) {
  const key = pkg.desiredKey ?? `${pkg.course.subject} ${pkg.course.catalogNumber}`;
  if (generator.pins[key] === pkg.packageKey) delete generator.pins[key];
  else generator.pins[key] = pkg.packageKey;
  runGenerator(generator.preferences);
}

// The planner's courses, limits and pins survive a reload, one set per term.
const PLANNER_KEY = (term) => `profscout.planner.${term}`;
let plannerTerm = "";
// What storage held when it was last read or written here, and what the planner
// was then. Every drawing used to save, so a tab that was only looked at put
// its old courses over the ones another tab had just added.
let plannerStored = null;
let plannerKept = "";

const storedPlanner = (term) => { try { return globalThis.localStorage?.getItem(PLANNER_KEY(term)) ?? null; } catch { return null; } };
const plannerNow = () => JSON.stringify({ desired: generator.desired, preferences: generator.preferences, pins: generator.pins });

function loadPlanner(term) {
  plannerTerm = term;
  generatorRequest += 1;
  let saved;
  plannerStored = storedPlanner(term);
  try { saved = JSON.parse(plannerStored ?? "null"); } catch { saved = null; }
  const fresh = { earliest: "", latest: "", excludeFull: true,
    allowedModes: [...INSTRUCTION_MODES], weights: { ...DEFAULT_GENERATOR_WEIGHTS } };
  const prefs = saved?.preferences && typeof saved.preferences === "object" ? saved.preferences : {};
  generator.desired = Array.isArray(saved?.desired) ? saved.desired.filter((c) => c && typeof c === "object" && c.key) : [];
  generator.preferences = { ...fresh, ...prefs, weights: { ...fresh.weights, ...(prefs.weights ?? {}) },
    allowedModes: Array.isArray(prefs.allowedModes) ? prefs.allowedModes : fresh.allowedModes };
  generator.pins = saved?.pins && typeof saved.pins === "object" ? saved.pins : {};
  generator.results = [];
  generator.phase = "idle";
  generator.note = "";
  plannerKept = plannerNow();
}

/** Store what changed here. With nothing changed here, take what another tab has stored since. */
function savePlanner(term) {
  const now = plannerNow();
  if (now === plannerKept) {
    if (storedPlanner(term) === plannerStored) return;
    const had = dropResults();
    loadPlanner(term);
    if (had) generator.note = CHANGED_NOTE;
    return;
  }
  try {
    globalThis.localStorage?.setItem(PLANNER_KEY(term), now);
    // Read back, since with no storage at all nothing was kept and nothing threw.
    plannerStored = storedPlanner(term);
    plannerKept = now;
  } catch { /* private mode or full storage: the planner still works for this visit */ }
}

/**
 * Where focus is in the planner, as a selector for the same control in the next
 * drawing. Redrawing replaces every node, which drops a keyboard user at the
 * top of the document.
 */
function plannerFocus() {
  const at = document.activeElement;
  if (!at?.closest?.(".generator")) return "";
  if (at.id) return `#${at.id}`;
  if (at.classList.contains("gen-pin")) return `.gen-pin[data-pin="${at.dataset.pin}"]`;
  if (at.classList.contains("gen-generate")) return ".gen-generate";
  // A button, not the course box, which would open a phone's keyboard.
  return ".gen-add-button";
}

const CHANGED_NOTE = "Your choices changed. Press Generate schedules to update.";

function paintGenerator(term = els.term.value) {
  if (term && term !== plannerTerm) loadPlanner(term);
  else if (term) savePlanner(term);
  state.view = "generator";
  els.welcome.hidden = true;
  // A redraw is no reason to lose what is being typed.
  generator.draft ||= els.results.querySelector("#gen-course")?.value ?? "";
  if ((generator.results.length || generator.phase === "loading") && generator.busy !== busyKey()) dropResults();
  const focused = plannerFocus();
  els.results.replaceChildren(renderGenerator({
    ...generator,
    onBack: openSchedule,
    onAdd: addDesiredCourse,
    onRemove: removeDesiredCourse,
    onSuggest: generatorSuggestions,
    onGenerate: (preferences) => {
      const own = generatorRequest + 1;
      // Not when a change since has dropped that run, or a course is being typed.
      return runGenerator(preferences).then(() => {
        if (own === generatorRequest && document.activeElement?.id !== "gen-course") showOutcome();
      });
    },
    // Not redrawn: that would take a half-typed time or an arrow-key choice
    // away. The form clears its own results when told they are out of date.
    onPreferences: (preferences) => {
      generator.preferences = preferences;
      if (term) savePlanner(term);
      const had = dropResults();
      setStatus(generator.note);
      return had ? generator.note : "";
    },
    onUnpin: unpinCourse,
    onUse: (result) => useGeneratedSchedule(result, term),
    onPin: toggleGeneratorPin,
  }));
  // What was typed comes back once, beside the note saying what is wrong with it.
  generator.draft = "";
  // While it loads the result cards are gone, and the page is too short to stay
  // where it was, so the place is kept until they are back.
  const place = generator.place;
  // Someone typing the next course by then is not pulled back to the button.
  const target = focused === "#gen-course" ? focused : (generator.phase !== "loading" && place?.focus) || focused;
  if (target) (els.results.querySelector(target) ?? els.results.querySelector(".gen-generate"))?.focus({ preventScroll: true });
  if (generator.phase !== "loading" && place) {
    document.querySelector("#centre").scrollTop = place.top;
    generator.place = null;
  }
  resetDetail();
  els.app.dataset.view = "results";
  setStatus(generator.note);
}

function sectionLink(classNumber) {
  return encodeUrl({ ...urlState(), classNumber: String(classNumber) }, location.href).href;
}

function deselectRows() {
  for (const row of els.results.querySelectorAll(".is-selected")) {
    row.classList.remove("is-selected");
    row.removeAttribute("aria-current");
  }
}

/**
 * Show a row's section and name it in the URL. `quiet` when a repaint is
 * putting back a section that was already open, rather than the student
 * picking one.
 */
function applySelection(row, { quiet = false } = {}) {
  const found = sectionIndex.get(row.dataset.classNumber);
  if (!found) return false;
  state.selected = row.dataset.classNumber;

  deselectRows();
  // Any note about a link that missed was about some other section.
  els.results.querySelector(".link-note")?.remove();
  row.classList.add("is-selected");
  // Selection is state, not just colour, so it is exposed rather than implied.
  row.setAttribute("aria-current", "true");

  const link = sectionLink(row.dataset.classNumber);
  // The term these rows were fetched for, not the one in the selector, which can
  // already have moved on while the next search is still running. Read once, so
  // the redraw below cannot land on a different term than the first paint. The
  // schedule is drawn for the selector's term at once, so its rows are that term's.
  const term = standsAlone() ? els.term.value : lastResult?.term ?? els.term.value;
  const draw = () => renderDetail({
    ...found, term, entries: currentEntries, listed: listedFor(found.course, term), formatDate, shareUrl: link,
    scheduled: Boolean(savedWith(schedule, term, found.section.classNumber)),
    onSchedule: () => toggleSchedule(found, term),
    notice: notStored ? NOT_STORED : "",
    switched: switchNote?.number === String(found.section.classNumber) && savedWith(schedule, term, switchNote.number) ? switchNote.text : "",
  });
  showDetail(draw(), { quiet });
  const openedVersion = detailVersion;
  history.replaceState(ownPlan(), "", link);

  // Shared detail metadata loads once; each subject's grade archive loads only
  // when a section in that subject is opened. Failed grade loads can retry.
  {
    // Memoised, so one attempt per page load: a missing snapshot will not appear
    // on the next click, and a loader that fails drops its own in-flight memo, so
    // without this every later click would start the dead fetch again.
    detailFiles ??= Promise.all([
      loadHeadshots().catch((error) => console.warn("headshots unavailable", error)),
      // Resolves to null, not an error, until the records request is fulfilled.
      loadGrades().catch((error) => console.warn("grade curves unavailable", error)),
    ]);
    // Bound to this row rather than the first one opened, or a section selected
    // while the files were still in flight would never get its pane back.
    // Redrawing the body rather than calling showDetail again leaves focus alone.
    const opened = row.dataset.classNumber;
    const stillOpen = () => openedVersion === detailVersion && opened === els.results.querySelector(".is-selected")?.dataset.classNumber;
    const redraw = () => keepingSaveFocus(() => els.detailBody.replaceChildren(draw()));
    Promise.all([detailFiles, loadGradeCourse(found.course).catch((error) => console.warn("grade history unavailable", error))]).then(() => {
      if (stillOpen()) redraw();
    });
    // One line needs this file, so the photo and grades do not wait for it.
    courseCodes ??= loadRatingCourses().catch((error) => console.warn("rating course codes unavailable", error));
    const fillReviews = () => {
      // The ratings themselves can land after the pane was drawn without them.
      if (stillOpen() && !addCourseShare(els.detailBody, found.section, found.course)) addReviews(els.detailBody, draw());
    };
    courseCodes.then(fillReviews);
    // Either file can be the last to land. One that failed is not asked for
    // again here: the next search does that, and this hears if it works.
    ratingsLanded.then(fillReviews);
  }
  return true;
}

function clearSelection() {
  state.selected = "";
  deselectRows();
  resetDetail();
  if (collapsed.matches) els.app.dataset.view = "results";
}

function selectSection(row, { byKey = false } = {}) {
  if (!sectionIndex.has(row.dataset.classNumber)) return;
  switchNote = null;
  // One history entry for the pane rather than one per section looked at: push
  // as it opens, replace while it is open, so Back closes it instead of walking
  // back through the whole visit. Either way applySelection writes the URL.
  if (!els.results.querySelector(".is-selected")) history.pushState(ownPlan(), "", location.href);
  applySelection(row);
  // From the keyboard, the pane is every remaining row away. Closing it goes back to the row.
  if (byKey) els.detail.focus();
}

function closeDetail() {
  state.selected = "";
  els.app.dataset.view = "results";
  resetDetail();
  // The pane is shut, so the link stops naming a section. The row keeps its
  // selection because focus is about to go back to it.
  writeUrl({ ...urlState(), classNumber: "" });
  // Back to the row that opened the pane where possible, so a keyboard user
  // resumes where they left off instead of at the top of the results.
  focusRow(els.results.querySelector(".is-selected"));
}

/** Focus a row, or the button that unfolds it when its course has been folded over it. */
function focusRow(row) {
  const folded = row?.closest("[hidden]") && row.closest(".course")?.querySelector(".course-toggle");
  (folded || row?.querySelector(".section-open") || row || els.results).focus();
}

// Focus collapses to the body when a control removes itself, which drops a
// keyboard user past the whole rail to the end of the document. Collapsed, an
// open detail pane is covering the results, so the pane on screen takes it
// instead. Never called from paint(): an ordinary filter change should leave
// focus where it is.
function focusResults() {
  (collapsed.matches && els.app.dataset.view === "detail" ? els.detail : els.results).focus();
}

// The status element is never removed or hidden, only its text changes. A live
// region that was hidden when content arrived usually goes unannounced.
function setStatus(message, kind = "info") {
  beforeWarning = null;
  els.status.textContent = message ?? "";
  els.status.dataset.kind = kind;
}

// aria-disabled, not the disabled property: searching by pressing Enter leaves
// focus on the button, and disabling it would throw that focus back to the body.
function setBusy(busy) {
  searching = busy;
  els.submit.setAttribute("aria-disabled", String(busy));
  els.results.setAttribute("aria-busy", String(busy));
}

/** The state the address bar describes right now. */
function urlState() {
  return decodeUrl(location.search);
}

/**
 * Put a state in the address bar. Every URL write goes through here.
 *
 * With `push`, a state naming a different search than the one in the address
 * bar gets its own history entry, so Back returns to the search before it.
 * Anything else, a filter, the plan, the open section, replaces the entry it
 * belongs to: those are views of one search, not places to go Back to.
 */
function writeUrl(next, { push = false } = {}) {
  const url = encodeUrl(next, location.href);
  if (push && searchKey(next) !== searchKey(urlState())) history.pushState(ownPlan(), "", url);
  else history.replaceState(ownPlan(), "", url);
}

/**
 * Marks a history entry whose plan is the student's own stored schedule. Coming
 * back to it later, when they have saved or removed a class in another tab, must
 * not read as opening someone's link. A schedule that is not stored has only the address.
 */
function ownPlan() {
  const term = els.term.value;
  const linked = awaitingShared(term) || unopened?.term === String(term);
  return state.view === "schedule" && term && !notStored && !linked ? { own: true } : null;
}

/**
 * The state to put in the address bar: the search from `state` (or the one
 * about to start), the filters off their controls, the plan, the view and the
 * open section. The term falls back to the selector's, then the address bar's,
 * while the term list is still loading, so an early filter click does not drop
 * the term a shared link named.
 */
function pageState(search = state.search) {
  const f = state.filters;
  const flags = Object.fromEntries(FLAG_KEYS.map((key) => [key, Boolean(f[key])]));
  const term = search.term || els.term.value || urlState().term;
  // The open section belongs to the search on screen; a search about to start
  // has none yet.
  const same = searchKey(search) === searchKey(state.search);
  return {
    q: search.q,
    person: search.person,
    term,
    plan: planParam(term),
    gen: search.gen,
    view: state.view === "list" ? "" : state.view,
    // Filters live in the URL so a filtered view can be shared or reloaded.
    filters: {
      days: f.days, avoid: f.avoid, busy: f.busy.map(formatBusy),
      from: f.from, to: f.to, rating: f.rating, sort: sortKey(), ...flags,
    },
    classNumber: same ? state.selected : "",
  };
}

/** Write the page's state to the URL. `push` when `search` is a new one. */
function syncUrl(search = state.search, { push = false } = {}) {
  // A link's section belongs to the search it arrived with, so retrying that
  // search after a 429 keeps it and searching for anything else drops it.
  if (!sameSearch(new URL(location.href), search.q, search.term || els.term.value)) pendingClass = "";
  writeUrl(pageState(search), { push });
}

/** A search the student asked for: give it a history entry, then run it. */
function startSearch(search) {
  syncUrl(search, { push: true });
  runSearch(search);
}

/** The search the controls describe: the box, the person picked, the term and the requirement. */
function searchFromControls(q = els.query.value) {
  return {
    q,
    person: q.trim() && els.query.dataset.person === q.trim() ? q.trim() : "",
    term: els.term.value,
    gen: genCategory() ?? "",
  };
}

/**
 * Go back to a search from history. The entry's filters and section were put
 * back by the popstate handler; this runs the entry's search in the entry's
 * view, without writing the URL, which already says what it should.
 */
function restoreSearch(entry) {
  if ([...els.term.options].some((option) => option.value === entry.term)) els.term.value = entry.term;
  selectView(entry.view || "list");
  runSearch({ ...entry, term: els.term.value });
}

/** The home page's way back to the saved classes, there only when there are some. */
function showSavedLink(term) {
  const link = document.querySelector("#welcome-saved");
  const saved = scheduleIds(schedule, term).length;
  if (!saved && document.activeElement === link) document.querySelector("#welcome-plan").focus({ preventScroll: true });
  link.hidden = !saved;
  document.querySelector("#welcome-saved-note").textContent = `${saved} saved section${saved === 1 ? "" : "s"} for ${termName(term)}`;
}

/**
 * The landing screen. Everything here comes from snapshots already in memory,
 * so it costs no extra request and never delays first paint. It also does not
 * touch the course index, which an earlier fix made lazy on purpose.
 */
function showWelcome(term) {
  els.welcome.hidden = false;
  const sections = seatsSectionCount(term);
  const bits = [termName(term)];
  if (sections) bits.push(`${sections.toLocaleString()} sections`);
  // The date comes from the index, so it is honest before this term's own file
  // lands. Dropped only once that file is known to have failed, since then
  // there are no numbers for it to date.
  if (seatsUpdated(term) && !seatsFailed(term)) bits.push(`seats as of ${formatDate(seatsUpdated(term))}`);
  els.wStats.textContent = bits.join(" · ");

  // Only people with classes this term, so no name here is a dead end. Without
  // that list the ratings alone cannot say who is teaching, and the line says so.
  // Asked for here, since this screen can be reached without starting on it.
  if (!favoritesSettled()) {
    loadFavorites().catch(() => {}).then(() => {
      if (!els.welcome.hidden && els.term.value === term) showWelcome(term);
    });
  }
  const ids = favoritesFor(term);
  const best = favoritesSettled() ? topRated({ ids }) : [];
  const rated = ratedCount();
  els.wSub.textContent = !rated || !best.length ? ""
    : ids ? `Teaching in ${termName(term)} · 50+ reviews each`
    : "50+ reviews each · availability varies by term";

  document.querySelector("#w-head").hidden = !best.length;
  // Saved sections are a tap away from the landing screen, not only after a search.
  showSavedLink(term);
  els.wList.replaceChildren(
    ...best.map((person) => {
      const name = `${person.firstName} ${person.lastName}`;
      const li = document.createElement("li");

      const button = document.createElement("button");
      button.type = "button";
      button.className = "w-name";
      button.dataset.q = name;
      button.textContent = name;
      li.append(button);

      const score = document.createElement("span");
      score.className = "w-score";
      score.textContent = Number(person.avgRating).toFixed(1);
      li.append(score);

      const meta = document.createElement("span");
      meta.className = "w-meta";
      meta.textContent = `${person.numRatings} ratings · ${person.department ?? ""}`;
      li.append(meta);
      return li;
    })
  );
}

/**
 * Drop the last search along with everything it put on screen. paint() repaints
 * from lastResult, so a result left behind comes back on the next filter click.
 */
function clearLastSearch() {
  lastResult = null;
  els.results.replaceChildren();
  resetDetail();
}

/** Run the search on screen again. */
function rerunSearch() {
  runSearch(state.search);
}

/**
 * Run a search and paint it. `search` is { q, person, term, gen }: the person a
 * name was narrowed to, if any, and the requirement, if any. The search box,
 * the person and the requirement picker are set to match, so the controls name
 * the search on screen even when it came from history or a term change.
 */
async function runSearch(search) {
  const q = String(search?.q ?? "");
  const term = search?.term ?? "";
  const gen = search?.gen || null;
  const selectedPerson = search?.person && search.person === q.trim() ? q.trim() : "";
  // A new search replaces the results, and collapsed the detail pane is covering
  // them. The empty-query and error paths below never reach paint().
  els.app.dataset.view = "results";
  if (!term) {
    // Reachable since an earlier fix moved the listeners above the term request. Hold the
    // call for init to run rather than search without a term.
    if (termsError) setStatus(termsError, "error");
    else if (q.trim() || gen) {
      queued = { q, person: selectedPerson, gen: gen ?? "" };
      setStatus("Still loading terms. Your search will run when they arrive.");
    }
    return;
  }
  // Before either branch: the landing screen is a place Back and Forward
  // return to as well, and has to be told apart from the search it replaced.
  const next = { q, person: selectedPerson, term, gen: gen ?? "" };
  // A section open in another search is not open in this one.
  if (searchKey(next) !== searchKey(state.search)) state.selected = "";
  state.search = next;
  els.query.value = q;
  els.query.dataset.person = selectedPerson;
  els.gen.value = gen && GEN_CATEGORIES.includes(gen) ? gen : "";
  // A requirement on its own is a search.
  if (!q.trim() && !gen) {
    // Supersede any search still in flight: it was started for whichever term
    // was selected then. Its finally checks the id, so the busy flag comes off here.
    const requestId = ++latestRequest;
    setBusy(false);
    clearLastSearch();
    showSortNote([], sortKey(), term);
    if (standsAlone()) {
      // Changing the term on Plan or Schedule stays there.
      paint(term);
      loadSeats(term).catch(() => {}).then(() => { if (requestId === latestRequest && state.view === "schedule") paint(term); });
      return;
    }
    showWelcome(term);
    markSources(term);
    setStatus(outageNote(term));
    // The section count and the date on that line come from this term's seat
    // snapshot, which the first visit to a term has not loaded yet.
    Promise.allSettled([loadRatings(), loadSeats(term)]).then(() => {
      if (requestId === latestRequest) showWelcome(term);
    });
    return;
  }
  els.welcome.hidden = true;

  const asked = joinSurname(q);
  const requestId = ++latestRequest;
  inFlightSearch = `${q.trim()}|${term}|${selectedPerson}`;
  setBusy(true);
  // The old term's schedule must not sit under the new term's name while this runs.
  if (standsAlone()) paint(term);
  setStatus("Searching...");
  try {
    // Ratings must be in hand before rendering, or instructors draw unrated and
    // never redraw. Awaited alongside the search rather than before it, so the
    // cost is the slower of the two and only on the first search.
    const [{ courses, totalItems, pagesFetched, pagesFailed }] = await Promise.all([
      searchAllPages({ q: asked, term, genCategory: gen }),
      loadRatings().catch(() => null),
      // Seats are per term since an earlier fix, so this term's snapshot has to be in hand
      // before the paint, or the first view after a switch shows none.
      loadSeats(term).catch(() => null),
      loadTrend(term),
    ]);
    if (requestId !== latestRequest) return; // a newer search already answered
    // Barrett's nightly file can name an instructor before the live class API
    // does. It is already awaited above for seats, so applying the fallback
    // adds no request to a course search.
    // A name query cannot discover unpublished assignments through the API.
    // Read the corresponding exact courses, keeping live times and rooms.
    const extraCodes = gen ? [] : recoveredCoursesFor(selectedPerson || asked, term);
    const extra = [];
    // Keep a common surname from issuing dozens of simultaneous API calls.
    for (let i = 0; i < extraCodes.length; i += 4) {
      extra.push(...await Promise.allSettled(extraCodes.slice(i, i + 4).map((code) => searchAllPages({ q: code, term }))));
      if (requestId !== latestRequest) return;
    }
    if (requestId !== latestRequest) return;
    // A lookup that failed outright is one page asked for and one lost.
    const pages = [{ pagesFetched, pagesFailed },
      ...extra.map((result) => (result.status === "fulfilled" ? result.value : { pagesFetched: 1, pagesFailed: 1 }))];
    const additions = extra.flatMap((result) => result.status === "fulfilled" ? result.value.courses : []);
    const roster = withSeatInstructors([...courses, ...additions], term);
    let filtered = selectedPerson ? filterInstructorCourses(roster, selectedPerson, samePerson, hasProfileNamed) : filterCourses(roster, asked);
    if (selectedPerson && !filtered.primary.length) {
      // Ohio State matches the full name it holds, so a short first name finds
      // nobody. The surname finds everyone who could be them.
      const wider = await searchAllPages({ q: surnameKey(selectedPerson), term, genCategory: gen }).catch(() => null);
      if (requestId !== latestRequest) return;
      pages.push(wider ?? { pagesFetched: 1, pagesFailed: 1 });
      if (wider) filtered = filterInstructorCourses(withSeatInstructors(wider.courses, term), selectedPerson, samePerson, hasProfileNamed);
    }
    // Every subject in the results, or a requirement spanning thirty of them
    // sorts by the GPA of the first few and calls the rest unknown.
    const subjects = [...new Set(filtered.primary.map((entry) => entry.course.subject))];
    const loadAll = async (list) => {
      for (let i = 0; i < list.length && requestId === latestRequest; i += 8) {
        await Promise.allSettled(list.slice(i, i + 8).map((subject) => loadGradeCourse({ subject })));
      }
    };
    // Thirty files are a long wait on a slow phone, so only the GPA order waits
    // for them. Otherwise the list comes first and its GPAs fill in.
    const later = sortKey() === "gpa" ? [] : subjects.splice(4);
    await loadAll(subjects);
    if (requestId !== latestRequest) return;
    if (requestId !== latestRequest) return;
    const total = (key) => pages.reduce((n, page) => n + page[key], 0);
    lastResult = { ...filtered, totalItems, term, instructor: selectedPerson, requestId,
      pagesFetched: total("pagesFetched"), pagesFailed: total("pagesFailed") };
    paint(term);
    if (later.length) {
      loadAll(later).then(() => {
        const list = state.view === "list" || state.view === "calendar";
        if (requestId === latestRequest && list && els.term.value === term) paint(term);
      });
    }
  } catch (error) {
    if (requestId !== latestRequest) return;
    clearLastSearch();
    showSortNote([], sortKey(), term);
    if (standsAlone()) paint(term);
    setStatus(error instanceof ApiError ? error.message : "Something went wrong. Try again.", "error");
    if (!(error instanceof ApiError)) console.error(error);
  } finally {
    if (requestId === latestRequest) setBusy(false);
  }
}

// Which snapshot each order needs. Earliest start time needs neither.
const SORT_SOURCE = {
  rating: "ratings",
  difficulty: "ratings",
  seats: "seats",
  gpa: "grades",
};

const SORT_UNKNOWN = {
  rating: "too few ratings to rank",
  difficulty: "too few ratings to rank",
  seats: "no seat count",
  start: "no meeting time",
  gpa: "no grade history for that instructor",
};

/** The tail the sort cannot place in the list on screen, counted rather than left unexplained. */
function showSortNote(entries, sort, term) {
  const n = state.view === "list" ? unknownSections(entries, sort, term) : 0;
  // Not "at the end": an unplaceable section sits at the end of its own block,
  // and that block is placed by whatever its other sections score.
  const lost = sort === "gpa" && entries.some((entry) => gradeLoadState(entry.course) === "failed");
  els.sortNote.textContent = n
    ? `${n} section${n === 1 ? "" : "s"} the sort could not place: ${lost ? "some grade records did not load, so search again to retry" : SORT_UNKNOWN[sort]}.`
    : "";
  els.sortNote.hidden = !n;
}

/** Names the snapshots that were asked for and did not arrive. Empty if none did. */
function outageNote(term) {
  const ratings = ratingsFailed();
  const dead = [];
  if (ratings) dead.push("instructor ratings");
  if (seatsFailed(term)) dead.push("seat counts");
  if (!dead.length) return "";
  // Ratings feed two of the three controls and seats one, so the count follows
  // the ratings file rather than how many files died.
  const off = ratings ? "filters that need them are" : "filter that needs them is";
  return `Could not load ${dead.join(" and ")}, so the ${off} off.`;
}

/**
 * Turn off the controls whose snapshot never arrived.
 *
 * Left on they filter against nothing, which either empties the page or does
 * nothing at all, and both look like the student's own choice.
 */
function markSources(term) {
  const ratings = ratingsFailed();
  const seats = seatsFailed(term);
  els.filters.rating.disabled = ratings;
  els.filters.ratedOnly.disabled = ratings;
  els.filters.hideFull.disabled = seats;
  // hideConsent and undergradOnly are absent on purpose: both read fields the
  // search response itself carries, so there is no snapshot to lose.

  // The orders read the same two snapshots the filters do. Left on, a sort with
  // nothing to read leaves the page in relevance order and blames every section
  // on screen for being unplaceable.
  const dead = { ratings, seats, grades: gradesFailed() };
  for (const option of els.sort.options) option.disabled = Boolean(dead[SORT_SOURCE[option.value]]);
  if (dead[SORT_SOURCE[state.filters.sort]]) {
    els.sort.value = "";
    state.filters = { ...state.filters, sort: "" };
    // A link is the shared copy of what the page is applying, so an order that
    // was just switched off cannot stay in one.
    const entry = urlState();
    writeUrl({ ...entry, filters: { ...entry.filters, sort: "" } });
  }
}

/**
 * A note under the results naming what it is not showing, with the button that
 * puts it back. Three callers, one shape.
 */
function hiddenNote(text, offer, extra = "") {
  const note = document.createElement("p");
  note.className = extra ? `hidden-note ${extra}` : "hidden-note";
  note.append(document.createTextNode(`${text} `));
  if (offer) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = offer.label;
    button.addEventListener("click", offer.act);
    note.append(button);
  }
  els.results.append(note);
}

/**
 * The search loads grades for the courses it lists. The related ones can span
 * many more subjects, so theirs wait until the student opens them.
 */
async function loadRelatedGrades(pile, related, term) {
  const subjects = [...new Set(related.map((entry) => entry.course.subject))]
    .filter((subject) => ["loading", "failed"].includes(gradeLoadState({ subject })));
  if (!subjects.length) return;
  for (let i = 0; i < subjects.length && pile.isConnected; i += 8) {
    await Promise.allSettled(subjects.slice(i, i + 8).map((subject) => loadGradeCourse({ subject })));
  }
  // Redrawn, filtered away or left behind by a new search.
  if (!pile.isConnected) return;
  // In place: a redraw closed open tables and moved the page under the reader.
  const cards = pile.querySelectorAll(".course");
  for (const card of cards) refreshGrades(card);
  if (sortKey() !== "gpa") return;
  const focused = document.activeElement;
  const order = sortEntries(related, "gpa", term);
  pile.append(...order.map((entry) => cards[related.indexOf(entry)]));
  if (pile.contains(focused)) focused.focus({ preventScroll: true });
}

/** Re-render from the last search. Filters never refetch. */
function paint(term = els.term.value) {
  markSources(term);
  // The one-tap chip above the results mirrors "Hide full sections" in Filters.
  const quick = document.querySelector("#quick-full");
  quick.checked = els.filters.hideFull.checked;
  quick.disabled = els.filters.hideFull.disabled;
  els.scheduleCount.textContent = String(scheduleIds(schedule, term).length);
  if (state.view === "schedule") { paintSchedule(term); return; }
  if (state.view === "generator") { paintGenerator(term); return; }
  // Collapsed, an open section covers the results; a repaint that keeps it
  // open keeps it covering them.
  const wasDetail = els.app.dataset.view === "detail";
  // Seat filters read the term the results are painted for.
  const filters = { ...state.filters, term };
  // The clear button tracks the filters, not the result, so it is set before
  // the bail below.
  els.clear.hidden = !isActive(filters);
  if (!lastResult) {
    showSortNote([], sortKey(), term);
    // Nothing to describe yet, but a dead snapshot still has to be named and a
    // term that loaded has to clear the note. Only on the landing screen: a
    // search that failed owns the status line and keeps it.
    if (!els.welcome.hidden) setStatus(outageNote(term));
    return;
  }

  // Class numbers are reused across terms, so repainting these against the new
  // term's snapshot finds a real seat row and draws a full section as open. The
  // `??` keeps a result written without the key from blanking every search.
  if ((lastResult.term ?? term) !== term) {
    clearLastSearch();
    showSortNote([], sortKey(), term);
    // The term change started a search, and that search owns the status line
    // until it answers. Blanking it left an empty page saying nothing at all,
    // with the query still in the box and aria-busy still on.
    if (!searching) setStatus("");
    return;
  }

  const p = applyFilters(lastResult.primary, filters);
  const r = applyFilters(lastResult.related, filters);

  const sort = sortKey();
  const primary = sortEntries(p.entries, sort, term);
  const related = sortEntries(r.entries, sort, term);
  // Primary only: the related pile is a collapsed <details> whose sections are
  // not built until it is opened, so counting it put a number beside the status
  // line bigger than the page's own total.
  showSortNote(primary, sort, term);
  const { hiddenSections, hiddenCourses } = hiddenFor(state.view, p, r);
  // A link's section is opened once and says so if it cannot be. A section the
  // student had open stays open if this repaint still shows it.
  const wanted = pendingClass;
  pendingClass = "";
  const kept = wanted ? "" : state.selected;

    currentEntries = [...primary, ...related];
    sectionIndex = new Map();
    for (const entry of currentEntries) {
      for (const section of entry.sections) {
        sectionIndex.set(String(section.classNumber), { section, course: entry.course });
      }
    }
  if (state.view === "calendar") {
    const day = !els.results.querySelector(".plan-week") && shownDay();
    els.results.replaceChildren(renderCalendar(primary, term));
    if (day) showDay(day);
    // Related courses are deliberately not plotted, since a grid of a hundred
    // courses is unreadable. Deliberate is not the same as silent.
    if (related.length) {
      hiddenNote(
        `${related.length} related course${related.length === 1 ? "" : "s"} are not on the grid.`,
        { label: "See them in list view", act: () => { setView("list"); focusResults(); } }
      );
    }
  } else {
    // A related course stays folded away until it is asked for, so a link into
    // one has to ask for it here rather than after the render.
    const openRelated = Boolean(wanted) && hasSection(related, wanted);
    renderResults(els.results, { primary, related, openRelated, openClass: wanted || kept }, term, sort);
    const pile = els.results.querySelector(".related");
    pile?.addEventListener("toggle", () => { if (pile.open) loadRelatedGrades(pile, related, term); });
  }
  resetDetail();
  els.app.dataset.view = "results";

  const missed = wanted ? openLinked(wanted) : classTermGone ? sayTermGone(term) : "";
  if (kept) keepSelection(kept, wasDetail);

  if (hiddenSections || hiddenCourses) {
    const parts = [];
    if (hiddenSections) parts.push(`${hiddenSections} section${hiddenSections === 1 ? "" : "s"}`);
    if (hiddenCourses) parts.push(`${hiddenCourses} course${hiddenCourses === 1 ? "" : "s"}`);
    // Never hide silently. Say what was removed and offer it back. Clearing
    // rather than overriding is what keeps the rail, the status line and the
    // URL from describing a set that is no longer on screen.
    hiddenNote(
      `${parts.join(" and ")} hidden by your filters.`,
      { label: "Show them anyway", act: () => { clearFilters(); focusResults(); } }
    );
  }

  // A page Ohio State dropped is a fault in the answer, not the query, so it is
  // offered back as a retry rather than as advice to narrow the search.
  const lostPages = formatLostPages(lastResult);
  if (lostPages) {
    hiddenNote("Some result pages did not load.", {
      label: "Try again",
      act: () => { rerunSearch(); focusResults(); },
    }, "retry-note");
  }

  // A search on its way owns the status line. These rows are the last one's,
  // redrawn because a filter changed, and counting them here would describe the
  // wrong course under the new name.
  if (searching && lastResult.requestId !== latestRequest) return;

  // A lost page, a dead snapshot and a link that missed all describe the page
  // rather than what the search found, so they trail the counts.
  const notes = [lostPages, outageNote(term), missed].filter(Boolean).join(" ");
  const withNotes = (line) => (notes ? `${line} ${notes}` : line);

  if (!primary.length) {
    const gen = genCategory();
    // Name the requirement, or an empty GE browse reads as a broken page.
    const empty = gen
      ? `Nothing in ${termName(term)} is listed under ${gen}${state.search.q.trim() ? ` for "${state.search.q.trim()}"` : ""}.`
      : lastResult.instructor
        ? `No classes found for ${lastResult.instructor} in ${termName(term)}. Try another term.`
        : `Nothing matched in ${termName(term)}. Try a subject and number, like CSE 2221.`;
    // Careful not to claim everything went when related courses may still be
    // on screen underneath this message.
    setStatus(withNotes(
      isActive(filters)
        ? `No sections match your filters in ${termName(term)}. Loosen one, or clear them.`
        : empty
    ));
    return;
  }

  const sections = primary.reduce((n, e) => n + e.sections.length, 0);
  const noun = primary.length === 1 ? "course" : "courses";
  const unit = sections === 1 ? "section" : "sections";
  // Barrett refreshes once a day, so the numbers are dated, and during a
  // registration window that distinction matters.
  const dated = seatsDated(term) && ` ${seatsDated(term)}`;
  const counts = `${primary.length} ${noun}, ${sections} ${unit} in ${termName(term)}.${dated}`;
  // The counts describe the fetch, not the filters, so this stays put when
  // filters hide rows: the search really did read only part of the answer.
  // A professor's own sections are all of them once every page arrived.
  const coverage = lastResult.instructor && !lastResult.pagesFailed ? "" : formatCoverage(lastResult);
  setStatus(withNotes(coverage ? `${counts} ${coverage}` : counts));
}

/**
 * Put back the section that was open before a repaint, without moving focus or
 * the layout. One the repaint no longer shows, filtered out or not plotted,
 * closes quietly: the student changed what is on screen, and a note for every
 * filter click would be noise.
 */
function keepSelection(classNumber, wasDetail) {
  const row = els.results.querySelector(`[data-class-number="${classNumber}"]`);
  if (row && applySelection(row, { quiet: true })) {
    if (wasDetail && collapsed.matches) els.app.dataset.view = "detail";
    return;
  }
  state.selected = "";
  writeUrl({ ...urlState(), classNumber: "" });
}

function sayTermGone(term) {
  classTermGone = false;
  const message = `This link names a section in a term that is not available right now, so it was not opened. This is ${termName(term)}.`;
  hiddenNote(message, null, "link-note");
  return message;
}

/**
 * Land a shared link on its section, or say why it is not on screen and give
 * that back to paint, since the note is not in a live region and the status is.
 * Returns "" when the link landed.
 */
function openLinked(classNumber) {
  const row = els.results.querySelector(`[data-class-number="${classNumber}"]`);
  if (row) { applySelection(row); return ""; }

  // The results, not the DOM. A section can be in them and still have no row:
  // the calendar plots primary courses only.
  const { message, offer } = missOutcome(classNumber, {
    inResults: sectionIndex.has(classNumber),
    inSearch: hasSection([...lastResult.primary, ...lastResult.related], classNumber),
  });

  const action = offer && {
    label: offer === "list" ? "See it in list view" : "Show it anyway",
    act: () => {
      pendingClass = classNumber;
      // Clearing rather than overriding is what keeps the rail, the status line
      // and the URL describing the set on screen. clearFilters repaints.
      if (offer === "list") setView("list");
      else clearFilters();
      focusResults();
    },
  };
  hiddenNote(message, action, "link-note");
  return message;
}

/** When the seat counts on screen were taken, or nothing when there are none. */
function seatsDated(term) {
  return seatsTerm(term) && seatsUpdated(term) ? `Seats as of ${formatDate(seatsUpdated(term))}.` : "";
}

function formatDate(iso) {
  const date = new Date(`${iso}T12:00:00`);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function termName(code) {
  const [, year, season] = /^1(\d\d)([248])$/.exec(code) ?? [];
  return terms.find((t) => t.code === code)?.name ?? (year ? `${{ 2: "Spring", 4: "Summer", 8: "Autumn" }[season]} 20${year}` : code);
}

async function init() {
  // Start the ratings download early so the first search rarely waits on it.
  loadRatings().catch((error) => console.warn("ratings unavailable", error));
  loadSeats(els.term.value).catch((error) => console.warn("seats unavailable", error));

  const params = new URLSearchParams(location.search);
  const sharedPlan = parsePlan(params.get("plan"));
  // Read before anything here writes an entry of its own.
  const ownEntry = history.state?.own === true;
  if (sharedPlan.length) sharedLoad = { ids: sharedPlan, term: "" };
  setBusy(false);
  setStatus("Loading terms...");
  els.term.disabled = true;

  // Before the network, not after: a shared link's filters and the day chips'
  // spoken state must not wait on the term service, which testing measured
  // leaving all five chips announcing as "Mo" when it failed.
  restoreFilters(decodeUrl(params).filters);

  els.gen.append(
    ...GEN_CATEGORIES.map((name) => {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      return option;
    })
  );
  // An unknown value searches for nothing, so drop it and say so rather than
  // serving the front page to someone who followed a link to a requirement.
  const gen = params.get("gen");
  if (GEN_CATEGORIES.includes(gen)) els.gen.value = gen;
  else if (gen) {
    staleGen = gen;
    writeUrl({ ...urlState(), gen: "" });
  }

  const initialQuery = params.get("q") ?? "";
  els.query.value = initialQuery;
  if (params.get("person") === initialQuery) els.query.dataset.person = initialQuery;
  // A link can name its view. The plan link opens the schedule regardless.
  const linkedView = params.get("view");
  if (VIEWS.includes(linkedView)) selectView(linkedView);
  // A shared link names a section for the first paint of the search it arrived
  // with. Not gated on the query: a Fulfills browse is a search too.
  pendingClass = classFromParams(params);

  // Listeners go on before the network: with no submit handler registered yet,
  // Enter is a plain browser navigation that eats the query, which is what an earlier fix
  // measured.
  els.gen.addEventListener("change", () => {
    selectView("list");
    startSearch({ ...state.search, term: state.search.term || els.term.value, gen: genCategory() ?? "" });
  });

  els.viewList.addEventListener("click", () => setView("list"));
  els.viewPlan.addEventListener("click", () => setView("generator"));
  // The landing screen hides the view tabs, so it carries its own way in.
  document.querySelector("#welcome-saved").addEventListener("click", openSchedule);
  document.querySelector("#welcome-search").addEventListener("click", () => document.querySelector("#search-launch").click());
  els.welcomePlan.addEventListener("click", () => {
    setView("generator");
    (els.results.querySelector("#gen-course") ?? els.results).focus();
  });
  els.viewCal.addEventListener("click", () => setView("calendar"));
  els.viewSchedule.addEventListener("click", () => {
    setView("schedule");
    const term = els.term.value;
    // A shared schedule on its way is about to take this one's place. Starting
    // a refresh of the old one here is what used to keep it off the screen.
    if (awaitingShared(term)) {
      if (termsError) setStatus(termsError, "error");
      else setStatus(SHARED_LOADING);
      return;
    }
    const ids = scheduleIds(schedule, term);
    if (!ids.length) return;
    const request = ++scheduleRefresh;
    const before = planIds(term);
    setStatus("Refreshing your schedule...");
    refreshSchedule(ids, term).then(({ note }) => {
      // A refresh can find that one saved class already comes with another.
      if (els.term.value === term) els.scheduleCount.textContent = String(scheduleIds(schedule, term).length);
      if (!refreshStillCurrent(request, term)) return;
      if (planIds(term) !== before) writeUrl({ ...urlState(), term, plan: planParam(term), classNumber: "" });
      scheduleNote = note;
      repaintSchedule(term);
    });
  });

  els.filters.addEventListener("change", (event) => {
    // The busy fields are not a filter until Add is pressed.
    if (event.target.closest("#f-busy")) return;
    captureFilters();
    syncUrl();
    paint();
  });

  els.busyAdd.addEventListener("click", addBusy);

  document.querySelector("#quick-full").addEventListener("change", (event) => {
    els.filters.hideFull.checked = event.target.checked;
    captureFilters();
    syncUrl();
    paint();
  });

  // Enter in a busy field adds. Making Add a submit button would do this for
  // free, but it would also make it the default button for the whole rail.
  for (const field of [els.busyStart, els.busyEnd]) {
    field.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      addBusy();
    });
  }

  els.busyDays.addEventListener("click", (event) => {
    const button = event.target.closest(".f-day");
    if (button) setBusyDay(button, button.dataset.state !== "busy");
  });

  els.busyList.addEventListener("click", (event) => {
    const chip = event.target.closest(".f-chip");
    if (!chip) return;
    const item = chip.closest("li");
    (item.nextElementSibling?.querySelector(".f-chip") ?? els.busyAdd).focus();
    item.remove();
    state.filters = { ...state.filters, busy: state.filters.busy.filter((block) => formatBusy(block) !== chip.dataset.busy) };
    syncUrl();
    paint();
  });

  els.sort.addEventListener("change", () => {
    captureFilters();
    syncUrl();
    paint();
  });

  els.days.addEventListener("click", (event) => {
    const button = event.target.closest(".f-day");
    if (!button) return;
    setDayState(button, NEXT_STATE[button.dataset.state] ?? "require");
    captureFilters();
    syncUrl();
    paint();
  });

  els.clear.addEventListener("click", () => {
    clearFilters();
    // Focus is leaving the panel, which would stay open on top of it.
    if (els.app.dataset.rail === "open") openRail(false);
    focusResults();
  });

  mountThemeToggle(els.railToggle);
  els.railToggle.addEventListener("click", () => {
    openRail(els.app.dataset.rail !== "open");
  });

  els.detailBack.addEventListener("click", closeDetail);

  // Returning to a wide layout must not leave the results hidden behind a
  // detail view that no longer takes over the screen.
  collapsed.addEventListener("change", (event) => {
    if (!event.matches) els.app.dataset.view = "results";
  });

  // Selecting a section is delegated, so results can re-render freely.
  els.results.addEventListener("click", (event) => {
    const teacher = event.target.closest(".teacher-open");
    if (teacher) {
      const find = () => els.results.querySelector(`.section[data-class-number="${teacher.dataset.openClass}"]`);
      // A long course starts folded, and its rows are not built until it opens.
      if (!find()) teacher.closest(".course")?.querySelector('.course-toggle[aria-expanded="false"]')?.click();
      const section = find();
      if (section) selectSection(section, { byKey: event.detail === 0 });
      return;
    }
    const row = event.target.closest(".section, .cal-item, .plan-open");
    // A button pressed from the keyboard is a click with no pointer behind it.
    if (row && !event.target.closest("a")) selectSection(row, { byKey: event.detail === 0 });
  });

  els.results.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const row = event.target.closest(".section, .plan-open");
    if (!row || event.target.closest("a")) return;
    event.preventDefault(); // Space would otherwise scroll the results pane
    selectSection(row, { byKey: true });
  });

  // An entry is the whole URL, so the filters it was written with come back
  // with the section rather than leaving the address bar describing a page that
  // is no longer on screen. An entry for another search runs that search again;
  // one for the search on screen, such as the one Back reaches by closing the
  // section pane, only repaints.
  window.addEventListener("storage", followOtherTab);
  window.addEventListener("popstate", () => {
    const params = new URLSearchParams(location.search);
    const entry = urlState();
    restoreFilters(entry.filters);
    const reading = els.detail.contains(document.activeElement) ? state.selected : "";
    clearSelection();
    pendingClass = classFromParams(params);
    // An entry written before the term list arrived names no term, and means
    // the one the page picked.
    const wanted = { ...entry, term: entry.term || els.term.value };
    if (searchKey(wanted) !== searchKey(state.search)) restoreSearch(wanted);
    else {
      selectView(entry.view || "list");
      if (!standsAlone() && !lastResult && !state.search.q.trim() && !state.search.gen) {
        els.results.replaceChildren();
        resetDetail();
        if (wanted.term) showWelcome(wanted.term);
      }
      paint();
      // Back shut the pane that had focus, so it goes to the row, as with the × button.
      if (reading && !els.results.querySelector(".is-selected")) focusRow(els.results.querySelector(`[data-class-number="${reading}"]`));
    }
    // The entry may hold the plan as it was then. What is saved now is newer,
    // and a reload must not open the old one over it.
    if (state.view === "schedule") syncUrl();
  });

  els.form.addEventListener("submit", (event) => {
    event.preventDefault();
    const search = searchFromControls();
    if (searching && inFlightSearch === `${search.q.trim()}|${search.term}|${search.person}`) return;
    // A submitted search is a request to see its results. Keeping Schedule
    // selected completed the request invisibly until the student clicked List.
    selectView("list");
    startSearch(search);
  });

  els.term.addEventListener("change", () => {
    // Re-run either way, and let runSearch own the snapshot wait. Repainting
    // only when the box had something in it left the previous term's rows on
    // screen under the new term's heading, and an empty box goes through the
    // welcome branch, which re-marks the controls for the new term. The search
    // re-run is the one on screen, not whatever was typed and never submitted.
    startSearch({ ...state.search, term: els.term.value });
  });

  els.welcome.addEventListener("click", (event) => {
    const button = event.target.closest("[data-q]");
    if (!button) return;
    const q = button.dataset.q;
    startSearch({ q, person: button.classList.contains("w-name") ? q : "", term: els.term.value, gen: genCategory() ?? "" });
    focusResults();
  });

  try {
    terms = await fetchTerms();
  } catch (error) {
    // OSU's term list can be down while its search still works, so fall back to
    // the terms named in our own seats index before giving up.
    terms = await savedTerms();
    if (!terms.length) {
      termsError = error instanceof ApiError ? error.message : "Could not load terms.";
      setStatus(termsError, "error");
      return;
    }
  }

  if (!terms.length) terms = await savedTerms();
  if (!terms.length) {
    termsError = "Ohio State is not listing any searchable terms right now.";
    setStatus(termsError, "error");
    return;
  }

  els.term.replaceChildren(
    ...terms.map((t) => {
      const option = document.createElement("option");
      option.value = t.code;
      option.textContent = t.name;
      return option;
    })
  );
  const wanted = params.get("term");
  const listed = terms.some((t) => t.code === wanted);
  els.term.value = listed ? wanted : defaultTerm(terms).code;
  els.term.disabled = false;
  if (pendingClass && wanted && !listed) {
    pendingClass = "";
    // Said beside the results the link asked for. A schedule link has none.
    classTermGone = Boolean(initialQuery || params.get("gen"));
    writeUrl({ ...urlState(), term: els.term.value, classNumber: "" });
  }
  // Class numbers are reused, so in another term a link's would be other classes.
  if (sharedPlan.length && wanted && !listed) {
    sharedLoad = null;
    selectView("schedule");
    const term = els.term.value;
    await Promise.allSettled([loadRatings(), loadSeats(term)]);
    if (state.view !== "schedule" || els.term.value !== term) return;
    scheduleNote = "This link is for a term that is not available right now, so it was not opened. Your own saved classes have not changed.";
    paint(term);
    return;
  }
  // A shared schedule contains only opaque class numbers. Resolve those
  // against the live course service before drawing it; ratings and today's
  // seat snapshot land alongside that work and never hold it up serially.
  // A plan that is already what is saved is this page being reloaded.
  // A link holds only so many, so a longer schedule is compared as it would be written.
  const mine = parsePlan(formatPlan(shareIds(schedule, els.term.value)));
  const same = sharedPlan.length === mine.length && sharedPlan.every((id) => mine.includes(id));
  // An entry this page wrote is the student's, even if a class came or went since.
  const isMine = same || (ownEntry && scheduleStored());
  if (sharedPlan.length && isMine && !params.get("view") && !initialQuery && !params.get("gen")) selectView("schedule");
  if (isMine) sharedLoad = null;
  if (isMine && !same) writeUrl({ ...urlState(), term: els.term.value, plan: planParam(els.term.value) });
  if (sharedPlan.length && !isMine) {
    selectView("schedule");
    const term = els.term.value;
    sharedLoad = { ids: sharedPlan, term };
    // On screen whenever the student is on this term's schedule, however they
    // got there. Anything they saved meanwhile is already in it.
    const onScreen = () => state.view === "schedule" && els.term.value === term;
    setStatus(SHARED_LOADING);
    await Promise.allSettled([loadRatings(), loadSeats(term)]);
    const { note, failed, before } = await refreshSchedule(sharedPlan, term, { addMissing: true });
    sharedLoad = null;
    if (failed) {
      unopened = { ids: sharedPlan, term };
      // Not loading is not a reason to lose either schedule. The student's own
      // stays, and so does the link, so a reload tries it again.
      if (!onScreen()) return;
      scheduleNote = "Ohio State did not answer, so the shared schedule could not be loaded. Reload the page to try again. Your own saved classes have not changed.";
      paintSchedule(term);
      els.scheduleCount.textContent = String(scheduleIds(schedule, term).length);
      return;
    }
    // The link is the sender's schedule for this term, not an instruction to
    // merge it with whichever sections the recipient already saved locally.
    // It still never deletes them silently: they are set aside, all of them, as
    // one the sender has too would otherwise go when their schedule does.
    const own = before.filter((item) => String(item.term) === String(term));
    // One already set aside has to know what this link brought, even when it brings nothing back.
    if (setAside[term] || own.some(notBack(term))) keepAside(term, "link", own);
    // The listeners are live while this runs, so a search started meanwhile
    // owns the page and the URL. The schedule is kept, just not drawn.
    if (!onScreen()) {
      notStored = !keepSchedule();
      if (!notStored) clearNotStored();
      els.scheduleCount.textContent = String(scheduleIds(schedule, els.term.value).length);
      // Not when the browser refused them: they are gone with this page.
      if (!notStored) showSavedLink(els.term.value);
      return;
    }
    scheduleNote = note;
    storeSchedule();
    paintSchedule(term);
    return;
  }

  // A search asked for while the terms were loading was refused, not dropped.
  const pending = queued ?? searchFromControls(initialQuery);
  if (pending.q.trim() || pending.gen) {
    // Its URL was written before there was a term to write, so the link it left
    // in the address bar names none and reopens on whichever term is default.
    if (queued) writeUrl({ ...urlState(), term: els.term.value });
    runSearch({ ...pending, term: els.term.value });
  } else if (state.view === "schedule" || state.view === "generator") {
    // A link to the schedule or the builder opens on it, not on the landing screen.
    paint();
    // Drawn at once from what is saved. Seats and ratings follow.
    const term = els.term.value;
    Promise.allSettled([loadRatings(), loadSeats(term)]).then(() => {
      if (state.view !== "schedule" || els.term.value !== term || state.selected) return;
      // A refresh may have finished first, and what it said still holds.
      scheduleNote ||= els.status.textContent;
      paintSchedule(term);
    });
  } else {
    // Ratings and the seats index are already in flight; fill the landing screen
    // once they land rather than showing an empty frame. The term's own seats
    // are another 69 KB and nothing on this screen shows a seat count, so they
    // are started but not waited on.
    setStatus(staleGen ? `ProfScout has no requirement called ${staleGen}. Pick one under Fulfills.` : "");
    const term = els.term.value;
    // A search started while these are in flight owns all three lines below and
    // may have moved the term, so a late describe puts the landing screen back
    // over finished results and marks the controls for the term it left.
    const requestId = latestRequest;
    const describe = () => {
      // Plan and Schedule opened meanwhile are not searches, but own the page too.
      if (requestId !== latestRequest || standsAlone()) return;
      markSources(term);
      if (!staleGen) setStatus(outageNote(term));
      showWelcome(term);
    };
    // Twice on purpose. The first run has the index and can already give the
    // section count and the date; the second is the only place a dead term file
    // can be announced, since the note above is written while it is still in
    // flight and reads clean.
    const seats = loadSeats(term).catch(() => {});
    Promise.allSettled([loadRatings(), loadSeats()]).then(describe);
    seats.then(describe);
  }
}

initCommandSearch();

init();
