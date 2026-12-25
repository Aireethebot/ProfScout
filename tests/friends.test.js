// Friends' schedules: reading a pasted link, turning it into classes, and the
// two answers the panel gives, what is shared and when everyone is free.

import test from "node:test";
import assert from "node:assert/strict";

import { busyTimes, freeTimes, parseFriendLink, resolveFriend, sharedClasses } from "../js/friends.js";
import { taught } from "./fixtures.js";

const MWF = ["monday", "wednesday", "friday"];
const TT = ["tuesday", "thursday"];
const part = (code, number, days, from, to) => {
  const [subject, catalogNumber] = code.split(" ");
  return { course: { subject, catalogNumber }, section: taught(number, days, from, to, ["Ann Taylor"]) };
};
const LINK = "https://aireethebot.github.io/ProfScout/?term=1272&plan=6274%2C24610&view=schedule";

test("a share link is read with or without a message around it", () => {
  const wanted = { term: "1272", ids: ["6274", "24610"] };
  assert.deepEqual(parseFriendLink(LINK), wanted);
  assert.deepEqual(parseFriendLink(`  my schedule (${LINK.replace("&view=schedule", "")}). see you!`), wanted);
  for (const bad of ["", "maya", null, "https://example.com/", "https://aireethebot.github.io/ProfScout/?term=1272&q=CSE+2221",
    "https://aireethebot.github.io/ProfScout/?plan=6274", "https://aireethebot.github.io/ProfScout/?term=1272&plan=<b>"]) {
    assert.equal(parseFriendLink(bad), null, String(bad));
  }
});

test("a recitation brings its lecture, and an unpicked one is named", async () => {
  const catalog = { 1: part("CSE 2221", 1, MWF, "9:00 AM", "9:55 AM"), 2: part("CSE 2221", 2, TT, "9:00 AM", "9:55 AM"),
    5: part("MATH 1151", 5, MWF, "11:00 AM", "11:55 AM"), 8: part("ART 1000", 8, TT, "1:00 PM", "1:55 PM"), 9: part("ART 1000", 9, MWF, "1:00 PM", "1:55 PM") };
  const asked = [];
  const find = async (number) => { asked.push(number); return catalog[number] ?? null; };
  const linked = (number) => ({ 2: { enrolls: ["1"], enrolledBy: [] }, 5: { enrolls: [], enrolledBy: ["6", "7"] }, 8: { enrolls: [], enrolledBy: ["9"] } })[number] ?? null;
  const answer = await resolveFriend(["2", "5", "8", "404"], find, linked);
  assert.deepEqual(answer.classes.map((one) => one.section.classNumber).sort(), ["1", "2", "5", "8", "9"]);
  assert.deepEqual(answer.unpicked, ["MATH 1151"]);
  assert.equal(answer.missing, 1);
  assert.equal(new Set(asked).size, asked.length, "nothing is asked for twice");
  await assert.rejects(resolveFriend(["1"], async () => { throw new Error("down"); }, linked), /down/);
});

test("a lecture with one way in brings that recitation, and the lab the recitation brings", async () => {
  const find = async (number) => part("PHYSICS 1250", Number(number), MWF, "9:00 AM", "9:55 AM");
  const links = { 1: { enrolls: [], enrolledBy: ["2"] }, 2: { enrolls: ["1", "3"], enrolledBy: [] }, 3: { enrolls: [], enrolledBy: ["2", "9"] } };
  const answer = await resolveFriend(["1"], find, (number) => links[number] ?? null);
  assert.deepEqual(answer.classes.map((one) => one.section.classNumber), ["1", "2", "3"]);
  assert.deepEqual(answer.unpicked, []);
  assert.equal(answer.missing, 0);
});

test("free time is what nobody has a class in, 9 to 8, and never a short gap", () => {
  const you = { classes: [part("A 1", 1, MWF, "8:00 AM", "9:30 AM"), part("A 2", 2, MWF, "12:00 PM", "12:55 PM")] };
  const maya = { classes: [part("B 1", 3, MWF, "9:15 AM", "11:20 AM"), part("B 2", 4, ["monday"], "7:30 PM", "9:00 PM")] };
  const [monday, tuesday, wednesday] = freeTimes([you, maya]);
  assert.deepEqual(monday.gaps, [{ start: 775, end: 1170 }], "11:20 to noon is 40 minutes, too short");
  assert.deepEqual(tuesday.gaps, [{ start: 540, end: 1200 }]);
  assert.deepEqual(wednesday.gaps, [{ start: 775, end: 1200 }]);
  assert.equal(freeTimes([you]).length, 5, "weekdays only");
});

test("a class inside a longer one does not open a gap", () => {
  const [monday] = freeTimes([{ classes: [part("A 1", 1, MWF, "9:00 AM", "3:00 PM"), part("A 2", 2, MWF, "10:00 AM", "10:55 AM")] }]);
  assert.deepEqual(monday.gaps, [{ start: 900, end: 1200 }]);
});

test("a section in two rooms is one time, and one with no time is none", () => {
  const twice = part("MUSIC 2203", 7, MWF, "4:10 PM", "5:05 PM");
  twice.section.meetings.push({ ...twice.section.meetings[0], buildingDescription: "Other Hall" });
  assert.equal(busyTimes([twice]).length, 3);
  assert.equal(busyTimes([{ course: { subject: "A", catalogNumber: "1" }, section: { classNumber: 9, meetings: [] } }]).length, 0);
});

test("shared classes say whether it is the section, the lecture or only the course", () => {
  const lecture = part("CSE 2221", 1, MWF, "9:00 AM", "9:55 AM");
  const lab = (n) => part("CSE 2221", n, TT, "9:00 AM", "9:55 AM");
  const mine = [lecture, lab(2), part("MATH 1151", 5, MWF, "11:00 AM", "11:55 AM")];
  const friend = (name, classes) => ({ name, classes });
  const [cse, ...rest] = sharedClasses(mine, [friend("Maya", [lecture, lab(2)]), friend("Jo", [lecture, lab(3)]), friend("Sam", [part("CSE 2221", 9, TT, "1:00 PM", "1:55 PM")]), friend("Lee", [])]);
  assert.equal(rest.length, 0);
  assert.deepEqual([cse.same, cse.lecture, cse.other].map((list) => list.map((one) => one.name)), [["Maya"], ["Jo"], ["Sam"]]);
});

test("sharing only a lab is not sharing the lecture", () => {
  const kind = (code, n, component) => { const one = part(code, n, TT, "9:00 AM", "9:55 AM"); one.section.component = component; return one; };
  const lab = kind("ECE 2060", 2, "Laboratory");
  const [ece] = sharedClasses([kind("ECE 2060", 1, "Lecture"), lab], [{ name: "Maya", classes: [lab] }]);
  assert.deepEqual([ece.lecture.length, ece.part.map((one) => one.name)], [0, ["Maya"]]);
});
