#!/usr/bin/env node
// Picks the home page's Student favorites for each term, into data/favorites.json.
//
// The best rated people at Ohio State are not all teaching at once, and a name on
// the home page that leads to no classes is a dead end. So this walks the ratings
// from the top and runs the same search a tap on the name runs, with the site's
// own matching code, keeping the people it finds classes for.
//
// Usage: node scripts/fetch-favorites.mjs   (after fetch-courses and fetch-ratings)

import { readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { searchAllPages } from '../js/api.js';
import { instructorsOf } from '../js/format.js';
import { filterInstructorCourses } from '../js/rank.js';
import { loadRatings, ratingFor, samePerson, topRated } from '../js/ratings.js';

const DATA = join(dirname(dirname(fileURLToPath(import.meta.url))), 'data');
const OUT_PATH = join(DATA, 'favorites.json');

// What the home page shows.
export const WANTED = 8;
// Fewer than this and something is wrong with the search, not with the term.
const MIN_FOUND = 4;
const RETRIES = 4;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function search(q, term) {
  for (let attempt = 0; ; attempt++) {
    try {
      const found = await searchAllPages({ q, term });
      // A lost page could hold the only classes this person has.
      if (found.pagesFailed) throw new Error(`${found.pagesFailed} pages did not arrive`);
      return found.courses;
    } catch (error) {
      if (attempt >= RETRIES) throw new Error(`search for ${q} in ${term}: ${error.message}`, { cause: error });
      await sleep(1000 * 2 ** attempt);
    }
  }
}

/**
 * Does a tap on this person's name lead to a class that shows their rating?
 * The rating check is what rules out a namesake, whose classes would come up too.
 */
export function teaches(courses, person) {
  const { primary } = filterInstructorCourses(courses, `${person.firstName} ${person.lastName}`, samePerson);
  return primary.some((entry) => entry.sections.some((section) =>
    instructorsOf(section).some((who) => ratingFor(who)?.legacyId === person.legacyId)));
}

/** The first `wanted` people, best rated first, who are teaching in the term. */
export async function favorites(people, term, { find = search, wanted = WANTED } = {}) {
  const ids = [];
  for (const person of people) {
    if (ids.length >= wanted) break;
    if (teaches(await find(`${person.firstName} ${person.lastName}`, term), person)) ids.push(person.legacyId);
  }
  return ids;
}

async function main() {
  const ratings = await readFile(join(DATA, 'ratings.json'), 'utf8');
  await loadRatings(`data:application/json;base64,${Buffer.from(ratings).toString('base64')}`);
  const people = topRated({ limit: Infinity });
  const terms = Object.keys(JSON.parse(await readFile(join(DATA, 'courses.json'), 'utf8')).terms).sort();
  const previous = await readFile(OUT_PATH, 'utf8').then((text) => JSON.parse(text).terms, () => ({}));

  const out = {};
  const short = [];
  await Promise.all(terms.map(async (term) => {
    try {
      const ids = await favorites(people, term);
      if (ids.length < MIN_FOUND) throw new Error(`only ${ids.length} found`);
      out[term] = ids;
      console.log(`${term}: ${ids.map((id) => people.find((p) => p.legacyId === id)).map((p) => `${p.firstName} ${p.lastName}`).join(', ')}`);
    } catch (error) {
      // The last good answer for a term beats none.
      if (previous[term]) out[term] = previous[term];
      short.push(`${term}: ${error.message}`);
    }
  }));

  const written = {
    source: 'data/ratings.json and https://content.osu.edu/v2/classes/search',
    note: 'RateMyProfessors ids of the best rated people with classes in each term, best first.',
    terms: Object.fromEntries(Object.entries(out).sort()),
  };
  const tmp = `${OUT_PATH}.tmp`;
  await writeFile(tmp, JSON.stringify(written, null, 0) + '\n', 'utf8');
  await rename(tmp, OUT_PATH); // atomic, so a crash cannot leave a partial file
  if (short.length) throw new Error(short.join('; '));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error(`fetch-favorites failed: ${error.message}`);
    process.exit(1);
  });
}
