// In plain English: The Friends part of the Schedule tab. Paste a friend's share link and their classes go on the
// calendar beside yours, with the classes you share and the times everyone is free.
//
// Friends live in this browser only, under their own storage key. Nothing here
// can write to the student's own schedule: it is handed in to be read.

import { distinctMeetings } from "./format.js";
import { toMinutes } from "./filters.js";
import { parsePlan } from "./schedule.js";
import { clock, layOutDay, printScale, slotInsets } from "./calendar.js";

export const FRIENDS_STORAGE_KEY = "profscout.friends.v1";
export const MAX_FRIENDS = 4;
export const FREE_FROM = 9 * 60;
export const FREE_TO = 20 * 60;
const MIN_FREE = 45;
const STALE_MS = 24 * 60 * 60 * 1000;
const PX_PER_MIN = 1.1;
const MIN_BLOCK = 26;

const DAYS = [
  ["monday", "Mon", "Monday"], ["tuesday", "Tue", "Tuesday"], ["wednesday", "Wed", "Wednesday"],
  ["thursday", "Thu", "Thursday"], ["friday", "Fri", "Friday"],
  ["saturday", "Sat", "Saturday"], ["sunday", "Sun", "Sunday"],
];
const WEEKDAYS = DAYS.slice(0, 5);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function names(list) {
  return list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

const codeOf = (course) => `${course.subject} ${course.catalogNumber}`;

/** The term and class numbers in a pasted share link, or null. A message around the link is fine. */
export function parseFriendLink(raw) {
  const text = String(raw ?? "").trim();
  const found = (/https?:\/\/\S+/.exec(text)?.[0] ?? text).replace(/[.,;:!?)>\]"']+$/, "");
  let url;
  try { url = new URL(found); } catch { return null; }
  const ids = parsePlan(url.searchParams.get("plan"));
  const term = url.searchParams.get("term") ?? "";
  return ids.length && /^\d{4}$/.test(term) ? { term, ids } : null;
}

function validFriend(friend) {
  return Boolean(friend) && typeof friend === "object" && typeof friend.name === "string" && friend.name !== ""
    && /^\d{4}$/.test(String(friend.term)) && Array.isArray(friend.ids) && Array.isArray(friend.classes)
    && (friend.unpicked === undefined || Array.isArray(friend.unpicked))
    && (friend.unlinked === undefined || Array.isArray(friend.unlinked))
    && friend.classes.every((part) => part?.course?.subject && part.course.catalogNumber && part.section?.classNumber
      && Array.isArray(part.section.meetings) && part.section.meetings.every((meeting) => meeting && typeof meeting === "object"));
}

export function loadFriends() {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(FRIENDS_STORAGE_KEY) ?? "null");
    return saved?.version === 1 && Array.isArray(saved.friends) ? saved.friends.filter(validFriend) : [];
  } catch { return []; }
}

function saveFriends(friends) {
  try {
    globalThis.localStorage?.setItem(FRIENDS_STORAGE_KEY, JSON.stringify({ version: 1, friends }));
    return true;
  } catch { return false; }
}

/** Only what the calendar needs, so four friends stay small in storage. */
function slim({ course, section }) {
  return {
    course: { subject: course.subject, catalogNumber: course.catalogNumber },
    section: { classNumber: String(section.classNumber), component: section.component, meetings: section.meetings ?? [] },
  };
}

/**
 * Turn a link's class numbers into classes. `find` looks one up and answers null
 * when Ohio State does not list it; `linked` is what the seat file pairs it with.
 * Throws when a lookup fails, since half a friend would read as free time.
 */
export async function resolveFriend(ids, find, linked) {
  const found = new Map();
  const lookUp = async (numbers) => {
    const list = [...new Set(numbers.map(String))].filter((number) => !found.has(number));
    // A few at a time: Ohio State turns away a burst.
    for (let i = 0; i < list.length; i += 4) {
      await Promise.all(list.slice(i, i + 4).map(async (number) => { found.set(number, await find(number)); }));
    }
  };
  await lookUp(ids);
  const known = ids.map(String).filter((number) => found.get(number));
  const all = new Set(known);
  const waysInto = (number) => (linked(number)?.enrolledBy ?? []).map(String);
  // A partner can bring partners of its own, as a recitation with a lab does.
  // A Set hands out what is added to it on the way.
  for (const number of all) {
    for (const partner of linked(number)?.enrolls ?? []) all.add(String(partner));
    const ways = waysInto(number);
    if (ways.length === 1) all.add(ways[0]);
  }
  await lookUp([...all]);
  const unpicked = new Set();
  for (const number of all) {
    const ways = waysInto(number);
    if (ways.length && found.get(number) && !ways.some((way) => all.has(way))) unpicked.add(codeOf(found.get(number).course));
  }
  return {
    classes: [...all].filter((number) => found.get(number)).map((number) => slim(found.get(number))),
    missing: ids.filter((number) => !found.get(String(number))).length + [...all].filter((number) => !found.get(number)).length,
    unpicked: [...unpicked],
  };
}

/** Every time these classes meet, as { day, start, end, code, number }. */
export function busyTimes(classes) {
  const times = [];
  const seen = new Set();
  for (const { course, section } of classes) {
    for (const meeting of distinctMeetings(section)) {
      const start = toMinutes(meeting.startTime);
      if (start == null) continue;
      const end = toMinutes(meeting.endTime) ?? start + 55;
      for (const [day] of DAYS) {
        const key = `${section.classNumber}|${day}|${start}|${end}`;
        if (!meeting[day] || seen.has(key)) continue;
        seen.add(key);
        times.push({ day, start, end, code: codeOf(course), number: String(section.classNumber) });
      }
    }
  }
  return times;
}

/** Courses with a class, or one day of it, that has no time to draw. */
function untimedCourses(classes) {
  const timed = new Set(busyTimes(classes).map((time) => time.number));
  return [...new Set(classes.filter(({ section }) => !timed.has(String(section.classNumber))
    || section.meetings.some((meeting) => toMinutes(meeting.startTime) == null && DAYS.some(([day]) => meeting[day])))
    .map((part) => codeOf(part.course)))];
}

/** Gaps of 45 minutes or more, 9 to 8 on weekdays, in which nobody has a class. */
export function freeTimes(people) {
  const busy = people.flatMap((person) => busyTimes(person.classes));
  return WEEKDAYS.map(([day]) => {
    const gaps = [];
    let from = FREE_FROM;
    const add = (to) => { if (to - from >= MIN_FREE) gaps.push({ start: from, end: to }); };
    for (const time of busy.filter((t) => t.day === day).sort((a, b) => a.start - b.start)) {
      add(Math.min(time.start, FREE_TO));
      from = Math.max(from, time.end);
    }
    add(FREE_TO);
    return { day, gaps };
  });
}

function byCourse(classes) {
  const courses = new Map();
  for (const { course, section } of classes) {
    const code = codeOf(course);
    if (!courses.has(code)) courses.set(code, new Map());
    courses.get(code).set(String(section.classNumber), section.component);
  }
  return courses;
}

/** The student's courses that a friend has too, and how close the match is. */
export function sharedClasses(mine, friends) {
  const theirs = friends.map((friend) => ({ friend, courses: byCourse(friend.classes) }));
  const shared = [];
  for (const [code, numbers] of byCourse(mine)) {
    const match = { code, same: [], lecture: [], part: [], other: [] };
    for (const { friend, courses } of theirs) {
      const own = courses.get(code);
      if (!own) continue;
      const common = [...own.keys()].filter((number) => numbers.has(number));
      const kind = !common.length ? "other" : common.length === own.size && common.length === numbers.size ? "same"
        : common.some((number) => own.get(number) === "Lecture") ? "lecture" : "part";
      match[kind].push(friend);
    }
    if (match.same.length || match.lecture.length || match.part.length || match.other.length) shared.push(match);
  }
  return shared;
}

function sharedText({ same, lecture, part, other }) {
  const say = (list, one, many) => (list.length ? `${names(list.map((friend) => friend.name))} ${list.length > 1 ? many : one}` : "");
  return [
    say(same, "is in your section", "are in your section"),
    say(lecture, "is in your lecture", "are in your lecture"),
    say(part, "is in one of your sections", "are in one of your sections"),
    say(other, "has a different section", "have different sections"),
  ].filter(Boolean).join(". ");
}

/**
 * The panel. One node for the life of the page, moved into each drawing of the
 * Schedule tab, so a redraw never takes away a half-typed name or link.
 */
export function createFriends({ termName, resolve }) {
  let friends = loadFriends();
  let kept = true;
  let view = { term: "", mine: [], week: null };
  // The student's classes with every lecture and lab they come with. A saved
  // schedule can lack one, and its time would be called free.
  let own = { key: "", state: "", classes: [], unpicked: [], unlinked: [], missing: 0 };
  let dayShown = "";
  let showFree = true;
  let adding = false;
  const hidden = new Set();
  const refreshed = new Set();

  const node = el("section", "friends");
  node.setAttribute("aria-label", "Friends");
  const card = el("div", "fr-card");
  const top = el("div", "fr-top");
  const count = el("span", "fr-count");
  top.append(el("h3", null, "Friends"), count);
  const people = el("div", "fr-people");
  const form = el("form", "fr-form");
  form.hidden = true;
  const field = (text, name, attributes) => {
    const label = el("label", null, text);
    const input = el("input");
    for (const [key, value] of Object.entries({ name, autocomplete: "off", ...attributes })) input.setAttribute(key, value);
    label.append(input);
    form.append(label);
    return input;
  };
  const nameBox = field("Their name", "friend-name", { type: "text", maxlength: "20", placeholder: "Maya" });
  const linkBox = field("Their ProfScout link", "friend-link", { type: "text", inputmode: "url", placeholder: "Paste the link they shared" });
  const submit = el("button", "fr-submit", "Add");
  submit.type = "submit";
  form.append(submit, el("p", null, "Ask them to press Share on their Schedule tab and send you the link. Friends are saved only in this browser, and your own schedule never changes."));
  const status = el("p", "fr-status");
  status.setAttribute("role", "status");
  card.append(top, people, form, status);
  const body = el("div", "fr-body");
  node.append(card, body);

  const say = (text, kind = "info") => { status.textContent = text; status.dataset.kind = kind; };
  const here = () => friends.filter((friend) => String(friend.term) === view.term);
  const idOf = (friend) => `${friend.term}:${friend.name.toLowerCase()}`;

  /** Every tab writes the whole list, so start from what another tab last stored. */
  function change(edit) {
    friends = edit(kept ? loadFriends() : friends);
    kept = saveFriends(friends);
  }

  const NOT_KEPT = " This browser could not store it, so it will be gone when you close this page.";

  function dot(person) {
    const mark = el("span", "fr-dot", [...person.name][0].toUpperCase());
    mark.style.setProperty("--who", `var(--who-${person.color})`);
    mark.setAttribute("aria-hidden", "true");
    return mark;
  }

  function drawPeople(list) {
    const chips = [{ name: "You", color: 0 }, ...list].map((person, i) => {
      const chip = el("span", "fr-chip");
      const label = el(i ? "button" : "span", "fr-name");
      label.append(dot(person), person.name);
      chip.append(label);
      if (!i) return chip;
      const shown = !hidden.has(person.id);
      label.type = "button";
      label.dataset.key = `show:${person.id}`;
      label.title = shown ? `Hide ${person.name}` : `Show ${person.name}`;
      label.setAttribute("aria-pressed", String(shown));
      label.addEventListener("click", () => {
        if (!hidden.delete(person.id)) hidden.add(person.id);
        draw();
      });
      const remove = el("button", "fr-remove", "×");
      remove.type = "button";
      remove.dataset.key = `remove:${person.id}`;
      remove.setAttribute("aria-label", `Remove ${person.name}`);
      remove.addEventListener("click", () => {
        change((all) => all.filter((friend) => idOf(friend) !== person.id));
        hidden.delete(person.id);
        say(`Removed ${person.name}.${kept ? "" : NOT_KEPT}`);
        draw();
        (people.querySelector(".fr-add") ?? nameBox).focus();
      });
      chip.append(remove);
      return chip;
    });
    const add = el("button", "fr-add", "+ Add a friend");
    add.type = "button";
    add.dataset.key = "add";
    add.setAttribute("aria-expanded", String(!form.hidden));
    add.addEventListener("click", () => {
      form.hidden = !form.hidden;
      add.setAttribute("aria-expanded", String(!form.hidden));
      say("");
      if (!form.hidden) nameBox.focus();
    });
    people.replaceChildren(...chips, add);
  }

  function drawShared(mine, list) {
    const box = el("section", "fr-card");
    box.append(el("h3", null, "Classes you share"));
    const rows = el("ul");
    for (const match of sharedClasses(mine.classes, list)) {
      const row = el("li");
      const text = el("div");
      text.append(el("strong", null, match.code), el("span", "fr-how", sharedText(match)));
      const dots = el("span", "fr-dots");
      dots.append(dot(mine), ...[...match.same, ...match.lecture, ...match.part, ...match.other].map(dot));
      row.append(text, dots);
      rows.append(row);
    }
    box.append(rows.children.length ? rows
      : el("p", "fr-none", mine.classes.length ? "No classes in common yet." : "Save your own classes to see which ones you share."));
    return box;
  }

  function drawFree(free) {
    const box = el("section", "fr-card");
    box.append(el("h3", null, "When everyone is free"));
    if (!free) {
      box.append(el("p", "fr-none", own.state === "failed" ? "Not shown until your linked classes can be checked. Press Schedule to try again." : "Checking your labs and recitations..."));
      return box;
    }
    const rows = el("ul");
    free.forEach(({ gaps }, i) => {
      const row = el("li");
      row.append(el("strong", null, WEEKDAYS[i][1]),
        el("span", gaps.length ? "fr-free" : "fr-none", gaps.map((gap) => `${clock(gap.start)} to ${clock(gap.end)}`).join(", ") || "No shared time"));
      rows.append(row);
    });
    box.append(rows);
    return box;
  }

  /** What the calendar cannot show, so a gap is not read as free time. */
  function drawNotes(everyone) {
    const notes = [];
    for (const person of everyone) {
      const you = person.color === 0;
      const has = you ? "You have" : `${person.name} has`;
      if (person.unpicked?.length) notes.push(`${has} not picked a lab or recitation for ${names(person.unpicked)}, so that time is not counted.`);
      if (person.unlinked?.length) notes.push(`${you ? "You" : person.name} may also need a lab, recitation or lecture for ${names(person.unlinked)}. Ohio State's data does not say, so that time is not counted.`);
      const untimed = untimedCourses(person.classes);
      if (untimed.length) notes.push(`${has} no set time for ${names(untimed)}.`);
      if (person.unchecked) notes.push(`${you ? "Your" : `${person.name}'s`} linked labs, lectures and recitations could not be checked, so some busy time may be missing.`);
      if (person.missing) notes.push(`${person.missing} of ${you ? "your" : `${person.name}'s`} classes could not be found, so they are not shown.`);
    }
    return notes.map((note) => el("p", "fr-note", note));
  }

  function drawWeek(everyone, free) {
    const blocks = new Map();
    for (const person of everyone) {
      for (const time of busyTimes(person.classes)) {
        const id = `${time.number}|${time.day}|${time.start}|${time.end}`;
        if (!blocks.has(id)) blocks.set(id, { ...time, id, who: [] });
        blocks.get(id).who.push(person);
      }
    }
    const all = [...blocks.values()];
    const opens = new Set(view.mine.map((part) => String(part.section.classNumber)));
    const first = Math.floor(Math.min(FREE_FROM, ...all.map((block) => block.start)) / 60) * 60;
    const last = Math.ceil(Math.max(FREE_TO, ...all.map((block) => block.end)) / 60) * 60;
    const height = (last - first) * PX_PER_MIN;
    const days = DAYS.filter(([key], i) => i < 5 || all.some((block) => block.day === key));
    if (!days.some(([key]) => key === dayShown)) dayShown = "monday";

    const wrap = el("div", "cal-wrap fr-week");
    const picker = el("div", "cal-days");
    picker.setAttribute("role", "group");
    picker.setAttribute("aria-label", "Day to show");
    const grid = el("div", "cal");
    grid.style.setProperty("--cal-days", days.length);
    grid.style.setProperty("--cal-print", printScale(height));
    const gutter = el("div", "cal-gutter");
    gutter.append(el("div", "cal-head"));
    for (let m = first; m < last; m += 60) {
      const mark = el("div", "cal-hour");
      mark.style.height = `${60 * PX_PER_MIN}px`;
      mark.append(el("span", null, clock(m)));
      gutter.append(mark);
    }
    grid.append(gutter);
    const columns = [];
    const show = () => {
      for (const { key, column, pick } of columns) {
        column.classList.toggle("is-shown", key === dayShown);
        pick.setAttribute("aria-pressed", String(key === dayShown));
      }
    };
    for (const [key, label, fullDay] of days) {
      const column = el("div", "cal-col");
      const pick = el("button", "cal-day", label);
      pick.type = "button";
      pick.setAttribute("aria-label", fullDay);
      pick.dataset.key = `day:${key}`;
      pick.addEventListener("click", () => { dayShown = key; show(); });
      picker.append(pick);
      columns.push({ key, column, pick });
      const space = el("div", "cal-body");
      space.style.height = `${height}px`;
      for (let m = first; m < last; m += 60) {
        const line = el("div", "cal-line");
        line.style.height = `${60 * PX_PER_MIN}px`;
        space.append(line);
      }
      const at = (box, start, end) => {
        box.style.top = `${(start - first) * PX_PER_MIN}px`;
        box.style.height = `${Math.max((end - start) * PX_PER_MIN, MIN_BLOCK)}px`;
      };
      for (const gap of showFree && free ? free.find((day) => day.day === key)?.gaps ?? [] : []) {
        const box = el("div", "fr-gap", "All free");
        box.title = `${clock(gap.start)} to ${clock(gap.end)}`;
        at(box, gap.start, gap.end);
        space.append(box);
      }
      const laid = layOutDay(all.filter((block) => block.day === key));
      // A day with three classes side by side needs more room than one with two.
      column.style.setProperty("--fr-split", Math.max(2, ...laid.map((block) => block.columns)));
      for (const { slot, column: place, columns: across, span } of laid) {
        // The student's own classes open like they do on the usual calendar.
        const mine = opens.has(slot.number);
        const box = el(mine ? "button" : "div", `fr-block${mine ? " cal-item" : ""}${slot.who.length > 1 ? " is-shared" : ""}`);
        box.style.setProperty("--who", `var(--who-${slot.who[0].color})`);
        at(box, slot.start, slot.end);
        const insets = slotInsets(place, across, span);
        if (insets) Object.assign(box.style, insets);
        const when = `${clock(slot.start)} to ${clock(slot.end)}`;
        const said = `${fullDay} ${when}, ${slot.code}, ${names(slot.who.map((person) => person.name))}`;
        box.title = said;
        const dots = el("span", "fr-dots");
        dots.append(...slot.who.map(dot));
        if (mine) {
          box.type = "button";
          box.dataset.key = `block:${slot.id}`;
          box.dataset.classNumber = slot.number;
          box.setAttribute("aria-label", said);
          box.append(el("strong", null, slot.code), dots);
        } else {
          box.append(el("strong", null, slot.code), dots, el("span", "visually-hidden", said));
        }
        space.append(box);
      }
      column.append(el("div", "cal-head", label), space);
      grid.append(column);
    }
    show();
    const scroll = el("div", "cal-scroll");
    scroll.tabIndex = 0;
    scroll.dataset.key = "grid";
    scroll.setAttribute("role", "group");
    scroll.setAttribute("aria-label", "Week grid with friends");
    scroll.append(grid);
    wrap.append(picker, scroll);
    return wrap;
  }

  function drawToggle() {
    const label = el("label", "fr-toggle");
    const box = el("input");
    box.type = "checkbox";
    box.checked = showFree;
    box.dataset.key = "free";
    box.addEventListener("change", () => { showFree = box.checked; draw(); });
    label.append(box, el("span", null, "Show free time on the calendar"));
    return label;
  }

  function focusKey(key) {
    [...node.querySelectorAll("[data-key]")].find((item) => item.dataset.key === key)?.focus({ preventScroll: true });
  }

  /** `keep` holds on to the class that is open; a new drawing of the tab closes it. */
  function draw(keep = true) {
    const open = keep ? node.querySelector(".is-selected")?.dataset.key : "";
    const across = node.querySelector(".cal-scroll")?.scrollLeft ?? 0;
    const focused = node.contains(document.activeElement) ? document.activeElement.dataset?.key : "";
    const list = here().map((friend) => ({ ...friend, id: idOf(friend) }));
    count.textContent = `${list.length} of ${MAX_FRIENDS} added`;
    drawPeople(list);
    if (view.week) view.week.hidden = list.length > 0;
    if (list.length) {
      const mine = { ...own, name: "You", color: 0, unchecked: own.unchecked };
      const shown = list.filter((friend) => !hidden.has(friend.id));
      const everyone = [mine, ...shown];
      const free = own.state === "done" ? freeTimes(everyone) : null;
      const cards = el("div", "fr-cards");
      cards.append(drawShared(mine, shown), drawFree(free));
      body.replaceChildren(cards, ...drawNotes(everyone), drawToggle(), drawWeek(everyone, free));
    } else body.replaceChildren();
    const scroll = node.querySelector(".cal-scroll");
    if (scroll) scroll.scrollLeft = across;
    // The page finds the open class by this mark, to finish or close its pane.
    const block = open ? [...node.querySelectorAll(".fr-block")].find((item) => item.dataset.key === open) : null;
    if (block) {
      block.classList.add("is-selected");
      block.setAttribute("aria-current", "true");
    }
    if (focused) focusKey(focused);
  }

  /** Only read here: what is found goes on the friends calendar, never into the schedule. */
  async function checkOwn() {
    if (!here().length) return;
    const { term, mine } = view;
    const ids = mine.map((part) => String(part.section.classNumber));
    const key = `${term}:${JSON.stringify(mine.map(slim))}`;
    if (own.key === key && own.state !== "failed") return;
    const again = own.key === key;
    own = { key, state: again ? "failed" : "checking", classes: mine, unpicked: [], unlinked: [], missing: 0 };
    const answer = await resolve(ids, term, mine).catch(() => null);
    if (own.key !== key) return;
    if (!answer && again) return;
    own = answer ? { ...own, ...answer, state: "done" } : { ...own, state: "failed" };
    draw();
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (adding) return;
    const name = nameBox.value.trim().slice(0, 20);
    const link = parseFriendLink(linkBox.value);
    const { term } = view;
    const wrong = (text, box) => { say(text, "error"); box.focus(); };
    if (!name) return wrong("Type a name for your friend.", nameBox);
    if (name.toLowerCase() === "you") return wrong("Pick another name. \"You\" is you.", nameBox);
    if (!link) return wrong("That is not a shared schedule. Ask them to press Share on their Schedule tab and send you that link.", linkBox);
    if (link.term !== term) return wrong(`That link is for ${termName(link.term)}. Switch to that term to add it.`, linkBox);
    const id = `${term}:${name.toLowerCase()}`;
    const old = here().find((friend) => idOf(friend) === id);
    if (!old && here().length >= MAX_FRIENDS) return wrong(`You can add up to ${MAX_FRIENDS} friends. Remove one first.`, nameBox);
    const typed = [nameBox.value, linkBox.value];
    adding = true;
    submit.setAttribute("aria-disabled", "true");
    say(`Looking up ${name}'s classes...`);
    let answer = null;
    try { answer = await resolve(link.ids, term); } catch (error) { console.warn("friend's classes unavailable", error); }
    adding = false;
    submit.removeAttribute("aria-disabled");
    if (!answer) return say("The class lookup did not answer, so your friend was not added. Try again in a moment.", "error");
    if (!answer.classes.length) return say("None of the classes in that link could be found, so your friend was not added.", "error");
    let full = false;
    change((all) => {
      const term4 = all.filter((friend) => String(friend.term) === term);
      const before = term4.find((friend) => idOf(friend) === id);
      full = !before && term4.length >= MAX_FRIENDS;
      if (full) return all;
      const free = [1, 2, 3, 4].find((color) => !term4.some((friend) => friend.color === color)) ?? 1;
      const friend = { name, term, ids: link.ids, color: before?.color ?? free, checked: Date.now(), ...answer };
      return before ? all.map((one) => (one === before ? friend : one)) : [...all, friend];
    });
    if (full) say(`You can add up to ${MAX_FRIENDS} friends. Remove one first.`, "error");
    else {
      refreshed.add(id);
      hidden.delete(id);
      // Whatever was typed while it was looking is for the next friend.
      if (nameBox.value === typed[0]) nameBox.value = "";
      if (linkBox.value === typed[1]) linkBox.value = "";
      const inForm = form.contains(document.activeElement);
      form.hidden = !nameBox.value && !linkBox.value;
      const where = view.term === term ? "" : ` to ${termName(term)}`;
      say(`${old ? "Updated" : "Added"} ${name}${where}.${kept ? "" : NOT_KEPT}`);
      checkOwn();
      draw();
      if (inForm && form.hidden) people.querySelector(".fr-add").focus({ preventScroll: true });
      return;
    }
    draw();
  });

  /** Times can change after a link is saved. Asked once a visit, and only when a day old or saved before `unlinked` was. */
  async function refreshStale() {
    for (const friend of here()) {
      const id = idOf(friend);
      if (refreshed.has(id) || (friend.unlinked && Date.now() - (friend.checked ?? 0) < STALE_MS)) continue;
      refreshed.add(id);
      const answer = await resolve(friend.ids, friend.term).catch(() => null);
      // Not answering, or finding nothing, is no reason to drop what is saved.
      if (!answer?.classes.length) continue;
      change((all) => all.map((one) => (idOf(one) === id && String(one.ids) === String(friend.ids)
        ? { ...one, checked: Date.now(), ...answer } : one)));
      draw();
    }
  }

  globalThis.window?.addEventListener("storage", (event) => {
    if (event.key !== FRIENDS_STORAGE_KEY && event.key !== null) return;
    friends = loadFriends();
    kept = true;
    checkOwn();
    draw();
  });

  return {
    node,
    focusKey,
    /** Draw for this term. `mine` is read, never changed; `week` is the usual calendar, hidden while friends are on. */
    update(next) {
      if (next.term !== view.term) say("");
      view = { ...next, term: String(next.term) };
      checkOwn();
      draw(false);
      refreshStale();
    },
  };
}
