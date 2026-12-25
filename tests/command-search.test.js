import test from 'node:test';
import assert from 'node:assert/strict';
import { isWholeQuery, joinSurname, namesIt, normalizeSearch, searchChoices, searchScore, instructorMatches, spaceCourseCode } from '../js/search-index.js';
import { filterInstructorCourses, parseQuery } from '../js/rank.js';
import { subjectScope } from '../js/api.js';
import { entry, taught } from './fixtures.js';

const choices = [
  { kind: 'person', label: 'Lisa Nguyen', detail: 'Professor' },
  { kind: 'person', label: 'Alisa Paulsen', detail: 'Professor' },
  { kind: 'person', label: 'Lisa D Pinkerton', detail: 'Professor' },
  { kind: 'person', label: 'Paolo Bucci', detail: 'Professor' },
  { kind: 'course', label: 'CSE 2221', extra: 'Software I: Software Components' },
  { kind: 'course', label: 'CSE 2231', extra: 'Software II: Software Development' },
];

test('all words must match a professor; a shared first name never suffices', () => {
  assert.deepEqual(searchChoices('Lisa Nguyen', choices).map((c) => c.label), ['Lisa Nguyen']);
  assert.equal(searchScore('Lisa Nguyen', 'Alisa Paulsen'), 0);
  assert.equal(searchScore('Lisa Nguyen', 'Lisa Pinkerton'), 0);
});

test('compact codes, partial words, and small transpositions are useful suggestions', () => {
  assert.equal(searchChoices('cse222', choices)[0].label, 'CSE 2221');
  assert.equal(searchChoices('cse2221', choices)[0].label, 'CSE 2221');
  assert.equal(searchChoices('paol buc', choices)[0].label, 'Paolo Bucci');
  assert.equal(searchChoices('softwrae', choices)[0].kind, 'course');
  assert.equal(searchChoices('ngueyn', choices)[0].label, 'Lisa Nguyen');
});

test('exact spelling outranks fuzzy suggestions and results are bounded', () => {
  assert.ok(searchScore('Paolo Bucci', 'Paolo Bucci') > searchScore('Paolo Bucci', 'Paulo Bucci'));
  assert.equal(searchChoices('cse', choices, 1).length, 1);
  assert.deepEqual(searchChoices('', choices), []);
  assert.equal(normalizeSearch('  José  García '), 'jose garcia');
});

test('a selected professor keeps only that instructor’s sections in mixed API results', () => {
  const days = ['monday'];
  const result = filterInstructorCourses([
    entry('GENED', '4001', 'Reflection', [taught(1, days, '9:00', '10:00', ['Alisa Paulsen']), taught(2, days, '9:00', '10:00', ['Lisa Nguyen'])]),
    entry('ENGLISH', '1110', 'Composition', [taught(3, days, '9:00', '10:00', ['Lisa D Pinkerton'])]),
  ], 'Lisa Nguyen');
  assert.deepEqual(result.primary.map((e) => e.sections.map((s) => s.classNumber)), [[2]]);
  assert.deepEqual(result.related, []);
  assert.equal(instructorMatches('Alisa Nguyen', 'Lisa Nguyen'), false);
  assert.equal(instructorMatches('Lisa Marie Nguyen', 'Lisa Nguyen'), true);
});

test('a whole word outranks the start of a longer one, and numbers are never typos', () => {
  const people = [{ kind: 'person', label: 'Smitha Rao' }, { kind: 'person', label: 'John Smith' }];
  assert.equal(searchChoices('smith', people)[0].label, 'John Smith');
  assert.deepEqual(searchChoices('MATH 1153', [{ kind: 'course', label: 'MATH 1150', extra: 'Precalculus' }]), []);
});

test('Enter runs what was typed when it is already whole', () => {
  const hits = (q) => searchChoices(q, choices);
  assert.equal(isWholeQuery('cse', hits('cse')), true);
  assert.equal(isWholeQuery('nguyen', hits('nguyen')), true);
  assert.equal(isWholeQuery('ngueyn', hits('ngueyn')), false);
  assert.equal(isWholeQuery('paol buc', hits('paol buc')), false);
});

test('a course code without its space still names the course', () => {
  assert.equal(spaceCourseCode('cse2221'), 'cse 2221');
  assert.equal(spaceCourseCode('ENGLISH1110.01'), 'ENGLISH 1110.01');
  assert.equal(spaceCourseCode('cse 2221!'), 'cse 2221');
  assert.equal(spaceCourseCode('Lisa Nguyen'), 'Lisa Nguyen');
  assert.equal(parseQuery('cse2221').number, '2221');
  assert.equal(subjectScope('cse2221').subject, 'cse');
});

test('a professor listed under a longer first name is still found', () => {
  const list = [entry('CSE', '3901', 'Web Apps', [taught(1, ['monday'], '9:00', '10:00', ['Satyanarayana Seetharaman'])])];
  assert.equal(filterInstructorCourses(list, 'Satya Seetharaman').primary.length, 0);
  assert.equal(filterInstructorCourses(list, 'Satya Seetharaman', () => true).primary.length, 1);
});

test('a professor is not opened for matching only their department', () => {
  const li = { kind: 'person', label: 'Na Li', extra: 'Computer Science' };
  assert.equal(namesIt('comp sci', li), false);
  assert.equal(namesIt('na l', li), true);
});

test("a name with an apostrophe is found with it, without it and with a space", async () => {
  const { instructorMatches, searchScore } = await import("../js/search-index.js");
  for (const typed of ["O'Brien", "O’Brien", "obrien", "o brien"]) {
    assert.equal(instructorMatches("Ed O'Brien", typed), true, typed);
    assert.ok(searchScore(typed, "Ed O'Brien") > 0, typed);
  }
  assert.equal(instructorMatches("Brienne Olsen", "obrien"), false);
});

test('a surname typed with a space for its apostrophe is still a whole surname', () => {
  const hits = [{ kind: 'person', label: "Erin O'Brien", extra: 'English' }];
  for (const typed of ['o brien', 'obrien', "o'brien"]) assert.equal(isWholeQuery(typed, hits), true, typed);
  assert.equal(isWholeQuery('o bri', hits), false);
});

test('a surname typed with a space is searched as one word', () => {
  assert.equal(joinSurname('o brien'), 'obrien');
  assert.equal(joinSurname("O Neill"), 'ONeill');
  for (const typed of ['o chem', 'O Chemistry', 'd day', 'vitamin d deficiency', "o'brien", 'cse 2221', 'd 12', 'paolo bucci', '']) assert.equal(joinSurname(typed), typed);
});

test("calc 2 finds Calculus II before a course number that starts with 2", () => {
  const courses = [["MATH 2153", "Calculus III"], ["MATH 1141", "Calculus with Review II"], ["MATH 1152", "Calculus II"], ["MATH 1151", "Calculus I"]]
    .map(([label, extra]) => ({ kind: 'course', label, extra }));
  assert.equal(searchChoices('calc 2', courses)[0].label, 'MATH 1152');
  assert.equal(searchChoices('calculus 3', courses)[0].label, 'MATH 2153');
  assert.equal(searchChoices('math 2', courses)[0].label, 'MATH 2153', 'a number after a subject is still a course number');
});

test("stats means the subject, not a word one letter away", () => {
  for (const [typed, read] of [["stats", "STAT"], ["Stats 3201", "STAT 3201"], ["stats3201", "STAT 3201"], ["intro stats", "intro stats"], ["statsig", "statsig"], ["1450 stats", "1450 STAT"], ["stats!", "STAT"]]) {
    assert.equal(spaceCourseCode(typed), read);
  }
});
