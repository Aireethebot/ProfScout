// In plain English: Builds the .ics file for "Add to calendar", so your schedule opens in Google, Apple or Outlook
// calendar. It skips days with no classes, like spring break.
//
// Export a schedule as an .ics file: one weekly repeating event per meeting,
// from the meeting's first day to its last. Opens in Google Calendar, Apple
// Calendar and Outlook.

import { distinctMeetings, instructorsOf } from "./format.js";
import { toMinutes } from "./filters.js";

const DAYS = [
  ["sunday", "SU"], ["monday", "MO"], ["tuesday", "TU"], ["wednesday", "WE"],
  ["thursday", "TH"], ["friday", "FR"], ["saturday", "SA"],
];

const pad = (n) => String(n).padStart(2, "0");

// University-wide days with no classes, so the calendar doesn't book a class on
// them. From the registrar's 5-year calendar, checked 2026-12-21:
// https://registrar.osu.edu/academic-calendar/academic-calendar-5-year-view-2023-2028/
// Add a term's dates here when it opens.
export const NO_CLASS_DAYS = [
  "2027-01-18", // Martin Luther King Jr. Day
  "2027-03-15", "2027-03-16", "2027-03-17", "2027-03-18", "2027-03-19", // Spring break
];

/** No-class days between `from` and `to` that land on one of `days` (getDay numbers). */
function skippedDays(from, to, days) {
  const lo = Date.UTC(from.y, from.m - 1, from.d);
  const hi = Date.UTC(to.y, to.m - 1, to.d);
  return NO_CLASS_DAYS.map(dateParts).filter((day) => {
    const t = Date.UTC(day.y, day.m - 1, day.d);
    return t >= lo && t <= hi && days.includes(new Date(t).getUTCDay());
  });
}

function escapeText(text) {
  return String(text ?? "").replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/([,;])/g, "\\$1");
}

// RFC 5545 wants lines no longer than 75 octets; fold with CRLF + space.
function fold(line) {
  const out = [];
  let rest = line;
  while (rest.length > 74) {
    out.push(rest.slice(0, 74));
    rest = " " + rest.slice(74);
  }
  out.push(rest);
  return out.join("\r\n");
}

/** One class held in two rooms at once is one event with two places. */
function oneEventEach(meetings) {
  const events = new Map();
  for (const meeting of meetings) {
    const place = meeting.buildingDescription || meeting.facilityDescription || "";
    const key = [meeting.startTime, meeting.endTime, meeting.startDate, meeting.endDate, ...DAYS.map(([day]) => Boolean(meeting[day]))].join("|");
    const event = events.get(key);
    if (!event) events.set(key, { ...meeting, places: place ? [place] : [] });
    else if (place && !event.places.includes(place)) event.places.push(place);
  }
  return [...events.values()];
}

/** The end of a day in Columbus, in UTC as UNTIL wants it. 7 PM there is already midnight UTC. */
function endOfDay({ y, m, d }) {
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return `${next.getUTCFullYear()}${pad(next.getUTCMonth() + 1)}${pad(next.getUTCDate())}T035959Z`;
}

function dateParts(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ""));
  return m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null;
}

const stamp = ({ y, m, d }, minutes) => `${y}${pad(m)}${pad(d)}T${pad(Math.floor(minutes / 60))}${pad(minutes % 60)}00`;

/** The first date on or after `start` that falls on one of `days` (getDay numbers). */
function firstOn(start, days) {
  const date = new Date(Date.UTC(start.y, start.m - 1, start.d));
  for (let i = 0; i < 7; i++) {
    if (days.includes(date.getUTCDay())) return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() };
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return start;
}

/**
 * parts: [{ course, section }]. Returns the .ics text, or "" when nothing in
 * the list has a set time.
 */
export function scheduleToIcs(parts, { now = new Date() } = {}) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//ProfScout//Schedule//EN",
    "CALSCALE:GREGORIAN",
    "X-WR-CALNAME:ProfScout schedule",
    "BEGIN:VTIMEZONE",
    "TZID:America/New_York",
    "BEGIN:DAYLIGHT",
    "TZOFFSETFROM:-0500",
    "TZOFFSETTO:-0400",
    "TZNAME:EDT",
    "DTSTART:19700308T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
    "END:DAYLIGHT",
    "BEGIN:STANDARD",
    "TZOFFSETFROM:-0400",
    "TZOFFSETTO:-0500",
    "TZNAME:EST",
    "DTSTART:19701101T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
    "END:STANDARD",
    "END:VTIMEZONE",
  ];
  const dtstamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
  let count = 0;

  for (const { course, section } of parts) {
    oneEventEach(distinctMeetings(section)).forEach((meeting, index) => {
      const start = toMinutes(meeting.startTime);
      if (start == null) return;
      const end = toMinutes(meeting.endTime) ?? start + 55;
      const days = DAYS.filter(([key]) => meeting[key]);
      if (!days.length) return;
      const from = dateParts(meeting.startDate ?? section.startDate);
      const to = dateParts(meeting.endDate ?? section.endDate);
      if (!from || !to) return;
      const dayNumbers = days.map(([key]) => DAYS.findIndex(([k]) => k === key));
      const first = firstOn(from, dayNumbers);
      const skipped = skippedDays(from, to, dayNumbers);
      const code = `${course.subject} ${course.catalogNumber}`;
      const people = instructorsOf(section).map((p) => p.name).join(" & ");
      const where = meeting.places.join(" and ");
      lines.push(
        "BEGIN:VEVENT",
        `UID:${section.classNumber}-${index}@profscout`,
        `DTSTAMP:${dtstamp}`,
        `DTSTART;TZID=America/New_York:${stamp(first, start)}`,
        `DTEND;TZID=America/New_York:${stamp(first, end)}`,
        `RRULE:FREQ=WEEKLY;BYDAY=${days.map(([, d]) => d).join(",")};UNTIL=${endOfDay(to)}`,
        ...(skipped.length ? [fold(`EXDATE;TZID=America/New_York:${skipped.map((day) => stamp(day, start)).join(",")}`)] : []),
        fold(`SUMMARY:${escapeText(`${code} ${section.component ?? ""}`.trim())}`),
        fold(`DESCRIPTION:${escapeText([course.title, `Section ${section.classNumber}`, people].filter(Boolean).join("\n"))}`),
      );
      if (where) lines.push(fold(`LOCATION:${escapeText(where)}`));
      lines.push("END:VEVENT");
      count++;
    });
  }
  lines.push("END:VCALENDAR");
  return count ? lines.join("\r\n") + "\r\n" : "";
}

export function downloadIcs(text, filename = "schedule.ics") {
  const blob = new Blob([text], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
