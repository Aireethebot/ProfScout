#!/usr/bin/env node
// Snapshots the full Ohio State roster from RateMyProfessors into data/ratings.json.
//
// The site is static and runs entirely in the browser, but RateMyProfessors sends no
// CORS headers, so the browser can never call it. This script runs in CI instead and
// commits the result as a plain asset that GitHub Pages serves.
//
// Usage: node scripts/fetch-ratings.mjs

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { countRefusal, refusalMessage } from "./guards.mjs";

const ENDPOINT = "https://www.ratemyprofessors.com/graphql";

// Opaque relay id for Ohio State University (Columbus), legacyId 724. The regional
// campuses (Marion, Lima, Newark, Mansfield, ATI) are separate schools upstream and
// are deliberately not included.
const SCHOOL_ID = "U2Nob29sLTcyNA==";
const SCHOOL_LEGACY_ID = 724;
const SCHOOL_NAME = "Ohio State University";

// Upstream rejects anything at or above 2000 outright. A large page is also the safer
// choice here: `after` cursors are just base64 of `arrayconnection:N`, and the index
// behind those offsets is rebuilt periodically, so a rebuild partway through a run
// shifts every later offset and the pass skips whatever moved across the boundary. At
// 500 the whole roster takes 17 requests instead of 42, which gives the index far fewer
// chances to shift under us. What it does drop is consistently the unrated tail, which
// is discarded below anyway: measured over six full runs, raw edge counts ranged 8306
// to 8337 of 8366 and every run still produced the identical 7367 rated records.
const PAGE_SIZE = 500;
const PAGE_DELAY_MS = 300;
const MAX_ATTEMPTS = 3;
const MAX_PAGES = 200; // stops a broken cursor from looping forever

// ~7.3k Ohio State professors have at least one rating. This is only the first-run
// backstop: what the run is really held to is the count already committed.
const MIN_EXPECTED = 5000;

// Practically every rated professor names at least one course, 7357 of 7367 on the
// run this was written against, so a collapse means courseCodes changed shape.
const MIN_TAUGHT = 5000;

const DATA_DIR = join(dirname(dirname(fileURLToPath(import.meta.url))), "data");
const OUT_PATH = join(DATA_DIR, "ratings.json");

// Course codes are 505 KB against the roster's 1.8 MB, and only the detail pane ever
// reads them, so they ship as their own file the page fetches when one is opened.
const COURSES_PATH = join(DATA_DIR, "ratings-courses.json");

// This public credential is what the RateMyProfessors web client itself sends.
const HEADERS = {
  "Content-Type": "application/json",
  Authorization: "Basic dGVzdDp0ZXN0",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
};

const QUERY = `query Roster($school: ID!, $first: Int!, $after: String) {
  newSearch {
    teachers(query: {text: "", schoolID: $school}, first: $first, after: $after) {
      resultCount
      pageInfo { hasNextPage endCursor }
      edges { node { legacyId firstName lastName department avgRating numRatings avgDifficulty wouldTakeAgainPercent
        ratingsDistribution { r1 r2 r3 r4 r5 }
        courseCodes { courseName courseCount } } }
    }
  }
}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchPage(after) {
  let lastError;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: HEADERS,
        body: JSON.stringify({ query: QUERY, variables: { school: SCHOOL_ID, first: PAGE_SIZE, after } }),
      });

      if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);

      const body = await response.json();
      if (body.errors?.length) throw new Error(`GraphQL: ${body.errors.map((e) => e.message).join("; ")}`);

      const teachers = body.data?.newSearch?.teachers;
      if (!teachers) throw new Error("response missing newSearch.teachers");

      return teachers;
    } catch (error) {
      lastError = error;
      if (attempt < MAX_ATTEMPTS) {
        const backoff = 1000 * 2 ** (attempt - 1);
        console.warn(`  attempt ${attempt} failed (${error.message}), retrying in ${backoff}ms`);
        await sleep(backoff);
      }
    }
  }

  throw new Error(`page failed after ${MAX_ATTEMPTS} attempts: ${lastError.message}`);
}

// One name arrives with its letters written as HTML codes, some of them twice over.
function plain(text) {
  const code = (whole, n) => (Number(n) > 0 && Number(n) <= 0x10ffff ? String.fromCodePoint(Number(n)) : whole);
  return (text ?? "").replace(/&(?:amp;)+/g, "&").replace(/&#(\d+);/g, code).trim();
}

function normalize(node) {
  // Upstream uses -1 as "no data" for these three rather than null, which would render
  // as a real score if passed straight through to the page.
  const score = (value) => (typeof value === "number" && value >= 0 ? value : null);

  // Key order is fixed here because JSON.stringify preserves insertion order, and the
  // file has to come out byte-identical when the roster has not changed.
  return {
    legacyId: node.legacyId,
    firstName: plain(node.firstName),
    lastName: plain(node.lastName),
    department: (node.department ?? "").trim(),
    avgRating: score(node.avgRating),
    numRatings: node.numRatings ?? 0,
    avgDifficulty: score(node.avgDifficulty),
    wouldTakeAgainPercent: score(node.wouldTakeAgainPercent),
    distribution: spread(node.ratingsDistribution),
  };
}

// The five per-score counts. Upstream also sends their sum as `total`, left out
// because it is the sum, though it is not always `numRatings` (see js/ratings.js).
function spread(dist) {
  if (!dist) return null;
  const counts = [dist.r1, dist.r2, dist.r3, dist.r4, dist.r5];
  return counts.every((n) => typeof n === "number" && n >= 0) ? counts : null;
}

// What raters typed as the course, kept verbatim. "CSE 2221", "cse2221", "CS2221" and
// a bare "2221" are all one course, and none of them is the catalog code, so the
// folding happens in js/ratings.js against the course actually on screen.
function courseCodes(node) {
  const codes = {};
  for (const code of node.courseCodes ?? []) {
    const name = (code?.courseName ?? "").trim();
    const count = code?.courseCount ?? 0;
    if (!name || count <= 0) continue;
    codes[name] = (codes[name] ?? 0) + count;
  }
  return codes;
}

// What the last run wrote. Missing or unreadable means a first run, not an error.
async function previousCount(path = OUT_PATH) {
  try {
    return JSON.parse(await readFile(path, "utf8")).professors?.length ?? 0;
  } catch {
    return 0;
  }
}

// The course-code file. Apart from main so a test can pin its shape without
// fetching the roster.
function courseIndex(taught, codes) {
  return {
    source: ENDPOINT,
    note: "Course names are free text typed by raters, not catalog codes.",
    count: taught.length,
    professors: Object.fromEntries(taught.map((p) => [p.legacyId, codes.get(p.legacyId)])),
  };
}

// Every reason not to write this run. Apart from main so a test can hold it to
// the file that is really committed.
async function writeRefusals(count, path = OUT_PATH) {
  return [countRefusal("rated professors", count, MIN_EXPECTED, await previousCount(path))];
}

async function main() {
  const professors = new Map(); // keyed by legacyId; paging can repeat an edge
  const codes = new Map();
  let after;
  let resultCount = 0;
  let pages = 0;

  while (pages < MAX_PAGES) {
    const teachers = await fetchPage(after);
    pages++;
    resultCount = teachers.resultCount ?? resultCount;

    for (const edge of teachers.edges ?? []) {
      const node = edge?.node;
      if (node?.legacyId == null) continue;
      professors.set(node.legacyId, normalize(node));
      codes.set(node.legacyId, courseCodes(node));
    }

    console.log(`page ${pages}: ${professors.size}/${resultCount}`);

    if (!teachers.pageInfo?.hasNextPage) break;
    after = teachers.pageInfo.endCursor;
    if (!after) break;

    await sleep(PAGE_DELAY_MS);
  }

  // Unrated professors are dropped: they have no score, no difficulty and no
  // would-take-again, so there is nothing for the site to put next to a name.
  const fresh = [...professors.values()].filter((p) => p.numRatings > 0);

  console.log(`fetched ${professors.size} of ${resultCount}, ${fresh.length} of them rated`);

  // Held to the ones with a score, so a run whose scores all came back empty is refused.
  const refusal = refusalMessage(await writeRefusals(fresh.filter((p) => p.avgRating !== null).length));
  if (refusal) {
    console.error(
      `Refusing to write ${OUT_PATH}. Upstream reported resultCount ${resultCount}.\n${refusal}`
    );
    process.exit(1);
  }

  const records = fresh.sort((a, b) => a.legacyId - b.legacyId);

  const snapshot = {
    school: { id: SCHOOL_ID, legacyId: SCHOOL_LEGACY_ID, name: SCHOOL_NAME },
    count: records.length,
    professors: records,
  };

  // No fetch timestamp on purpose: it would change every night and defeat the
  // commit-only-when-changed check. The commit date already records when it ran.
  const json = JSON.stringify(snapshot, null, 0) + "\n";

  await mkdir(dirname(OUT_PATH), { recursive: true });
  const tmp = `${OUT_PATH}.tmp`;
  await writeFile(tmp, json, "utf8");
  await rename(tmp, OUT_PATH); // rename is atomic, so a crash cannot leave a partial file

  console.log(`Wrote ${records.length} professors to ${OUT_PATH} (${json.length} bytes)`);

  // Checked after ratings.json is safely written, so a change to courseCodes costs
  // the new file and not the nightly refresh the whole site runs on.
  const taught = records.filter((p) => Object.keys(codes.get(p.legacyId) ?? {}).length);
  if (taught.length < MIN_TAUGHT) {
    console.error(
      `Only ${taught.length} of ${records.length} rated professors list a course code, ` +
        `expected at least ${MIN_TAUGHT}. Leaving ${COURSES_PATH} untouched.`
    );
    process.exit(1);
  }

  // Compact rather than indented like ratings.json. Nothing but the detail pane reads
  // this file, and at two-space indent the same codes come to 851 KB instead of 505.
  const coursesJson = JSON.stringify(courseIndex(taught, codes), null, 0) + "\n";
  const coursesTmp = `${COURSES_PATH}.tmp`;
  await writeFile(coursesTmp, coursesJson, "utf8");
  await rename(coursesTmp, COURSES_PATH);

  console.log(`Wrote course codes for ${taught.length} professors to ${COURSES_PATH} (${coursesJson.length} bytes)`);
}

// Exported so a test can drive the write gate without fetching the roster.
export { courseCodes, courseIndex, normalize, previousCount, writeRefusals };

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error(`fetch-ratings failed: ${error.message}`);
    process.exit(1);
  });
}
