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
  assert.match(ics, /RRULE:FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20270426T235959Z/);
  assert.match(ics, /SUMMARY:CSE 2221 Lecture/);
  assert.match(ics, /LOCATION:Dreese Lab 357/);
  assert.equal((ics.match(/BEGIN:VEVENT/g) ?? []).length, 1);
});

test("nothing with a set time means nothing to export", () => {
  assert.equal(scheduleToIcs([{ course, section: { ...section, meetings: [{ ...meeting, startTime: null }] } }]), "");
});
