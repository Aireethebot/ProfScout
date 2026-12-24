// In plain English: Loads RateMyProfessors ratings (saved ahead of time, since the browser can't ask RMP directly)
// and matches them to instructor names.
//
// RateMyProfessors ratings, joined onto instructor names.
//
// The snapshot is built nightly by scripts/fetch-ratings.mjs because RMP sends
// no CORS headers and a browser can never call it directly.


const SCHOOL_LEGACY_ID = 724;
const SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv", "v"]);

let index = null;
let loading = null;
let failed = false;

// Course codes are their own file, 151 KB gzipped against the roster's 211 KB, and
// only the detail pane ever reads them. Fetched when a section is opened.
let courses = null;
let coursesLoading = null;

/**
 * OSU returns full legal names ("Diana Ikenberry Kline") while RMP holds the
 * everyday form ("Diana Kline"), so exact matching misses. Key on first and
 * last name only, ignoring middle names and generational suffixes.
 */
export function nameKey(full) {
  const parts = String(full ?? "")
    .normalize("NFD").replace(/\p{M}/gu, "") // Inés and Ines are one name
    .toLowerCase()
    .replace(/[.,'`’-]/g, "")
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return "";

  let end = parts.length - 1;
  while (end > 0 && SUFFIXES.has(parts[end])) end--;
  return end === 0 ? parts[0] : `${parts[0]} ${parts[end]}`;
}

/** Surname alone, for the fallback pass. */
export function surnameKey(full) {
  const key = nameKey(full);
  const parts = key.split(" ");
  return parts[parts.length - 1] ?? "";
}

function joinedName(full) {
  return String(full ?? "").toLowerCase().replace(/[^\p{L}]/gu, "");
}

const nameWords = (full) => String(full ?? "").trim().split(/\s+/).length;

function firstName(full) {
  return nameKey(full).split(" ")[0] ?? "";
}

// Short forms people actually go by. Sharing the first few letters is not
// enough: it gave Guangyu Li the 1.2 that belongs to Guang Li, and Youngseok
// Kim the 2.5 that belongs to Young Kim.
const NICKNAMES = new Map(Object.entries({
  abby: "abigail", alex: "alexander alexandra alexandre alexis", art: "arthur", barb: "barbara",
  ben: "benjamin", brad: "bradley bradford", chris: "christopher christine christina christian",
  cliff: "clifford", dan: "daniel danielle", deb: "deborah debra", don: "donald", doug: "douglas douglass",
  frank: "franklin", fred: "frederick fredrick", geoff: "geoffrey", gil: "gilbert", greg: "gregory gregor",
  jan: "janet", jeff: "jeffrey jeffery jeffory", jen: "jennifer", jess: "jessica", jon: "jonathan jonathon", josh: "joshua",
  kam: "kameron", ken: "kenneth", kim: "kimberly", kris: "kristin kristen kristina", mat: "mathew matthew", matt: "matthew",
  max: "maxwell", meg: "megan", mel: "melissa melanie", mitch: "mitchell", nathan: "nathaniel",
  nic: "nicholas nickolas", nick: "nickolas nickolaus", norm: "norman", pam: "pamela", pat: "patrick patricia", pete: "peter",
  phil: "philip phillip", ray: "raymond", rich: "richard", rob: "robert", ron: "ronald", russ: "russell",
  sam: "samuel samantha", sara: "sarah", satya: "satyanarayana", stan: "stanley", stef: "stefani stefanie", steph: "stephanie",
  steve: "steven", theo: "theodore", tim: "timothy", val: "valerie", vic: "victor victoria",
  vince: "vincent", vlad: "vladimir", walt: "walter", wes: "wesley weston", will: "william",
  zac: "zachary zachery", zach: "zachary zachery",
}).map(([short, long]) => [short, long.split(" ")]));

/**
 * Do two first names plausibly belong to the same person?
 *
 * OSU uses legal names, RMP uses whatever students typed, so "Timothy" appears
 * as "Tim". Only a known short form counts. No rating is better than somebody
 * else's.
 */
function compatibleFirstNames(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  return Boolean(NICKNAMES.get(a)?.includes(b) || NICKNAMES.get(b)?.includes(a));
}

// People at Ohio State who share a name with somebody else's profile, checked
// by hand against 2026 and Spring 2027 classes: Jeffrey Sutton in Law was showing the
// 2.5 of Jeffrey Sutton in Mechanical Engineering. A name alone cannot tell
// them apart, so these are listed by OSU name.number.
const NOT_THEIR_PROFILE = new Set([
  "adams.2844", "anderson.3097", "bond.389", "brooks.556", "buchanan.2", "clark.2913", "cooper.2089",
  "johnson.42", "johnson.4156", "johnson.11569", "jones.8304", "lee.5064", "lee.11412", "lewis.239",
  "liu.13138", "miller.10749", "miller.12803", "moore.1408", "moore.4540", "rubinstein.48", "sutton.44",
  "taylor.1886", "taylor.2770", "thomas.4840", "wang.10986", "ward.233", "watkins.222", "williams.4219",
  "wilson.6064", "yilmaz.11", "zhang.3978",
]);

let announce;
/** Settles when the ratings are in, on whichever attempt that is. Waiting on it never asks for the file. */
export const ratingsLanded = new Promise((resolve) => { announce = resolve; });

export async function loadRatings(baseUrl = "data/ratings.json") {
  if (index) return index;
  if (loading) return loading;

  loading = (async () => {
    // Every search waits for this file, so one that stalls has to give up.
    const response = await fetch(baseUrl, { signal: AbortSignal.timeout?.(20000) });
    if (!response.ok) throw new Error(`ratings ${response.status}`);
    const data = await response.json();

    const byKey = new Map();
    const bySurname = new Map();
    for (const person of data.professors ?? []) {
      const full = `${person.firstName} ${person.lastName}`;
      const key = nameKey(full);
      if (!key) continue;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(person);

      const last = surnameKey(full);
      if (!bySurname.has(last)) bySurname.set(last, []);
      bySurname.get(last).push(person);
    }
    index = { byKey, bySurname };
    // A retry that lands has to stop reading as failed, as seats.js does.
    failed = false;
    announce();
    return index;
  })().catch((error) => {
    // A cached rejection would pin the failure for the life of the tab, and
    // every caller swallows the error, so the flag is the only signal left.
    loading = null;
    failed = true;
    throw error;
  });

  return loading;
}

/** True once the snapshot has been asked for and did not arrive. */
export function ratingsFailed() {
  return failed;
}

/**
 * The per-professor course codes, for courseShare.
 *
 * A failure is not cached, matching js/seats.js. Whether anything asks again is
 * the caller's business.
 */
export async function loadRatingCourses(baseUrl = "data/ratings-courses.json") {
  if (courses) return courses;

  coursesLoading ??= (async () => {
    const response = await fetch(baseUrl, { signal: AbortSignal.timeout?.(20000) });
    if (!response.ok) throw new Error(`ratings courses ${response.status}`);
    return (await response.json()).professors ?? {};
  })().catch((error) => {
    coursesLoading = null;
    throw error;
  });

  courses = await coursesLoading;
  return courses;
}

/**
 * Look up one instructor, given as a name or as a person with a name and email.
 * Pass the person where there is one: only the email can rule out a namesake.
 *
 * Returns null when the name is absent, and also when two different professors
 * share a first and last name. Showing one of them would be a coin flip, and a
 * wrong rating is worse than no rating.
 */
export function ratingFor(who, idx = index) {
  if (!idx) return null;
  const name = typeof who === "string" ? who : who?.name;
  if (NOT_THEIR_PROFILE.has(String(who?.email ?? "").toLowerCase().split("@")[0])) return null;

  const exact = idx.byKey.get(nameKey(name));
  if (exact?.length === 1) return exact[0];
  if (exact?.length > 1) {
    // Their middle names can still tell them apart. A name without one cannot:
    // it may be the short form of either.
    const full = joinedName(name);
    const whole = nameWords(name) > 2 ? exact.filter((p) => joinedName(`${p.firstName} ${p.lastName}`) === full) : [];
    return whole.length === 1 ? whole[0] : null; // otherwise ambiguous, do not guess
  }

  // The same letters, split differently: Chun Ning Lau and ChunNing Lau.
  const joined = joinedName(name);
  const same = (idx.bySurname.get(surnameKey(name)) ?? []).filter((p) => joinedName(`${p.firstName} ${p.lastName}`) === joined);
  if (same.length === 1) return same[0];

  // Fallback: same surname, plausible first name, resolving to exactly one person.
  const candidates = idx.bySurname.get(surnameKey(name)) ?? [];
  if (!candidates.length) return null;
  const first = firstName(name);
  const theirs = candidates.map((p) => firstName(`${p.firstName} ${p.lastName}`));
  const viable = candidates.filter((_, i) => compatibleFirstNames(first, theirs[i]));
  // Ruling a name out is not the same as it not being there. "Ji" cannot answer
  // for "Jiangmeng", but it is still a second Wang, so it has to block the guess
  // instead of clearing the way for Jin Wang.
  const related = theirs.filter((t) => t.startsWith(first) || first.startsWith(t));
  return viable.length === 1 && related.length === 1 ? viable[0] : null;
}

/** Are two spellings one person: the same first and last name, or the same RateMyProfessors profile? */
export function samePerson(a, b) {
  if (nameKey(a).includes(" ") && nameKey(a) === nameKey(b)) return true;
  const one = ratingFor(a);
  return Boolean(one) && one === ratingFor(b);
}

/** Does this listed person have the RateMyProfessors profile that goes by exactly the chosen name? */
export function hasProfileNamed(person, name) {
  const profile = ratingFor(name);
  return Boolean(profile) && joinedName(`${profile.firstName} ${profile.lastName}`) === joinedName(name)
    && ratingFor(person) === profile;
}

/**
 * The five per-score counts and their total, or null when there is nothing to draw.
 *
 * The total is summed here rather than read off numRatings, which upstream reports
 * as a different number for 616 of the 7367 rated professors, so the segments have
 * to divide by the counts or they will not fill the bar.
 */
export function ratingSpread(person) {
  const counts = person?.distribution;
  if (!Array.isArray(counts) || counts.length !== 5) return null;
  if (!counts.every((n) => typeof n === "number" && n >= 0)) return null;

  const total = counts.reduce((sum, n) => sum + n, 0);
  return total > 0 ? { counts, total } : null;
}

/**
 * Fold a rater's course text onto a subject and a number.
 *
 * Students type this field by hand, so one course arrives as "CSE 2221", "cse2221",
 * "CS2221" and a bare "2221". Text carrying no number ("PHYSICS", "art", "N/A") names
 * no course and gets null, which is 4.2% of the 33041 codes in the snapshot.
 */
export function courseCode(text) {
  const clean = String(text ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const parts = /^([A-Z]*)(\d+[A-Z]*)$/.exec(clean);
  return parts ? { subject: parts[1], number: parts[2] } : null;
}

/**
 * How many of an instructor's ratings name the course on screen, and the code to
 * print them against. Null when the file has not loaded or lists nobody by that id.
 *
 * The number decides the match and the subject only narrows it, because a bare "2221"
 * on this professor's own page is this professor's 2221. A number that does not match
 * is left alone, so the pre-semester CSE 321 never becomes a CSE 2221 rating.
 */
export function courseShare(person, course, table = courses) {
  const codes = table?.[person?.legacyId];
  if (!codes) return null;

  const subject = String(course?.subject ?? "").toUpperCase();
  const catalogNumber = String(course?.catalogNumber ?? "").toUpperCase();
  const number = catalogNumber.replace(/[^A-Z0-9]/g, "");

  // Nobody types the dot in "2001.01", so 23% of the catalog needs its stem to count
  // too. Safe because only 9 of those 1136 numbers also exist plain, unlike the 259
  // letter-suffixed ones, where 187 have a plain sibling whose ratings it would steal.
  const stem = /^\d+\./.test(catalogNumber) ? catalogNumber.split(".")[0] : "";
  const names = (code) => code.number === number || (stem !== "" && code.number === stem);

  // Raters abbreviate ("CS2221") and spell out ("CHEMISTRY1250"), so either side
  // can be the longer string.
  const mine = (code) => subject.startsWith(code.subject) || code.subject.startsWith(subject);

  const rows = Object.entries(codes).map(([text, count]) => [courseCode(text), count]);
  const codeTotal = rows.reduce((sum, [, count]) => sum + count, 0);
  if (codeTotal === 0) return null;

  // A bare number is only ambiguous when this professor also carries it under a
  // subject that is not this one, which is the case where their 2221 could be
  // someone else's 2221 and counting it would be the confident wrong answer.
  const contested = rows.some(([code]) => code?.subject && names(code) && !mine(code));

  let matched = 0;
  let exact = true;
  for (const [code, count] of rows) {
    if (!code || !names(code)) continue;
    if (code.subject ? !mine(code) : contested) continue;
    matched += count;
    if (code.number !== number) exact = false;
  }

  // The figure above prints numRatings, so dividing by anything else puts two totals
  // for one professor in the same block.
  const total = person?.numRatings > 0 ? person.numRatings : codeTotal;
  return {
    matched: Math.min(matched, total),
    total,
    code: `${subject} ${exact ? catalogNumber : stem}`,
  };
}

export function searchUrl(name) {
  return `https://www.ratemyprofessors.com/search/professors/${SCHOOL_LEGACY_ID}?q=${encodeURIComponent(name)}`;
}

export function profileUrl(legacyId) {
  return `https://www.ratemyprofessors.com/professor/${legacyId}`;
}

/**
 * Best rated instructors, restricted to those with enough ratings to mean
 * anything. 332 people clear 50 ratings; a 5.0 from two students does not
 * belong on a leaderboard.
 */
export function topRated({ minRatings = 50, limit = 8, ids = null } = {}) {
  let people = index?.byKey ? [...index.byKey.values()].flat() : [];
  if (ids) people = people.filter((p) => ids.includes(p.legacyId));
  return people
    .filter((p) => p.numRatings >= minRatings && p.avgRating != null)
    .sort((a, b) => b.avgRating - a.avgRating || b.numRatings - a.numRatings)
    .slice(0, limit);
}

// Who of the best rated has classes in each term, worked out ahead of time by
// scripts/fetch-favorites.mjs.
let teaching = null;
let teachingLoading = null;
let teachingSettled = false;

export async function loadFavorites(baseUrl = "data/favorites.json") {
  if (teaching) return teaching;
  teachingLoading ??= (async () => {
    const response = await fetch(baseUrl, { signal: AbortSignal.timeout?.(8000) });
    if (!response.ok) throw new Error(`favorites ${response.status}`);
    return (await response.json()).terms ?? {};
  })().catch((error) => { teachingLoading = null; throw error; }).finally(() => { teachingSettled = true; });
  teaching = await teachingLoading;
  return teaching;
}

/** False until the list has arrived or failed, so nothing is drawn only to be swapped out. */
export function favoritesSettled() {
  return teachingSettled;
}

/** The RateMyProfessors ids to show for a term, or null when that is not known. */
export function favoritesFor(term) {
  return teaching?.[String(term)] ?? null;
}

/** How many instructors carry at least one rating. */
export function ratedCount() {
  return index?.byKey ? [...index.byKey.values()].reduce((n, list) => n + list.length, 0) : 0;
}
