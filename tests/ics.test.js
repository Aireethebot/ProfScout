import { test } from "node:test";
import assert from "node:assert/strict";
import { scheduleToIcs } from "../js/ics.js";

const meeting = {
  startTime: "8:00 am", endTime: "8:55 am", startDate: "2027-01-11", endDate: "2027-04-26",
  monday: false, tuesday: true, wednesday: false, thursday: true, friday: false, saturday: false, sunday: false,
  buildingDescription: "Dreese Lab 357",
};
const section = { classNumber: 5168, component: "Lecture", meetings: [meeting], instructors: [{ displayName: "Paolo Bucci" }] };
const course = { subject: "CSE", catalogNumber: "2221", title: "Software I: Software Components" };

test("a weekly section becomes one repeating event from its first meeting day", () => {
  const ics = scheduleToIcs([{ course, section }], { now: new Date(Date.UTC(2026, 11, 20)) });
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /DTSTART;TZID=America\/New_York:20270112T080000/); // Jan 11 is a Monday, first class Tuesday
  assert.match(ics, /DTEND;TZID=America\/New_York:20270112T085500/);
  assert.match(ics, /RRULE:FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20270427T035959Z/);
  assert.match(ics, /SUMMARY:CSE 2221 Lecture/);
  assert.match(ics, /LOCATION:Dreese Lab 357/);
  assert.equal((ics.match(/BEGIN:VEVENT/g) ?? []).length, 1);
});

test("nothing with a set time means nothing to export", () => {
  assert.equal(scheduleToIcs([{ course, section: { ...section, meetings: [{ ...meeting, startTime: null }] } }]), "");
});

test("spring break and MLK Day are skipped on the days the class meets", () => {
  const ics = scheduleToIcs([{ course, section }], { now: new Date(Date.UTC(2026, 11, 20)) });
  // Tuesday/Thursday class: break week Tue 16 and Thu 18. MLK Day is a Monday, so not this class.
  assert.match(ics, /EXDATE;TZID=America\/New_York:20270316T080000,20270318T080000\r\n/);
  const mwf = { ...meeting, monday: true, tuesday: false, wednesday: true, thursday: false, friday: true };
  const other = scheduleToIcs([{ course, section: { ...section, meetings: [mwf] } }], { now: new Date(Date.UTC(2026, 11, 20)) });
  // Long lines are folded, so compare the unfolded text.
  assert.match(other.replace(/\r\n /g, ""), /EXDATE;TZID=America\/New_York:20270118T080000,20270315T080000,20270317T080000,20270319T080000\r\n/);
});

test("one class in two rooms at once is one event naming both", () => {
  const rooms = [{ ...meeting, buildingDescription: "Gerlach Hall", buildingDescriptionShort: "GE" }, { ...meeting, buildingDescription: "Schoenbaum Hall", buildingDescriptionShort: "SB" }];
  const ics = scheduleToIcs([{ course, section: { ...section, meetings: rooms } }], { now: new Date(Date.UTC(2026, 11, 20)) });
  assert.equal(ics.match(/BEGIN:VEVENT/g).length, 1);
  assert.match(ics, /LOCATION:Gerlach Hall and Schoenbaum Hall/);
});
