// In plain English: Seat counts per section (enrolled / limit / waitlist), from a snapshot of OSU's schedule site.
// Also knows which lecture and lab must be taken together.
//
// Per-section seat counts from Barrett's schedule, snapshotted daily by
// scripts/fetch-seats.mjs.
//
// OSU's own API cannot supply these: it reports one enrollment figure per
// course and repeats it onto every section, so it calls a 41/40 section "Open".
// See docs/osu-api.md.
//
// The snapshot is one file per term plus a small index, and a term is fetched
// when it is asked for. All three terms at once would be 154 KB gzipped on the
// eager path, before anything renders, to carry two terms most visitors never
// select. Loading one is 17 to 79 KB and a switch pays for itself once.

import { recoveredInstructors } from "./instructors.js";

let index = null;
let indexLoading = null;
let indexFailed = false;

// Term code to that term's snapshot. Seats are only ever read out of this map
// under the key asked for, so a term that has not loaded reads as unknown and
// can never pick up another term's numbers.
const loaded = new Map();
const loadingTerms = new Map();
// Terms whose file was asked for and did not arrive. Per term, so one dead
// file does not condemn a term that loaded fine.
const failedTerms = new Set();

// Term code to that term's link index, built from the snapshot on first ask.
const links = new Map();

async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout?.(20000) });
  if (!response.ok) throw new Error(`seats ${response.status}`);
  return response.json();
}

function dirOf(url) {
  return url.slice(0, url.lastIndexOf("/") + 1);
}

function entryFor(term) {
  if (!term) return null;
  return index?.terms?.find((t) => String(t.term) === String(term)) ?? null;
}

/**
 * Load the index, and one term's seats if a term is named.
 *
 * Resolves to the index either way. Safe to call repeatedly: the index is
 * fetched once and each term once. Rejects if a fetch fails, and a failed term
 * can be retried by calling again.
 */
export async function loadSeats(term, url = "data/seats.json") {
  if (!index) {
    // Cleared only on failure, so a failed index can be retried while a good
    // one is never fetched twice.
    indexLoading ??= getJson(url).catch((error) => {
      indexLoading = null;
      indexFailed = true;
      throw error;
    });
    index = await indexLoading;
    indexFailed = false;
  }

  const key = String(term ?? "");
  const entry = entryFor(key);
  // No entry means Barrett publishes nothing for that term. That is an answer,
  // not a failure, so there is nothing to fetch and nothing to throw.
  if (!entry || loaded.has(key)) return index;

  let pending = loadingTerms.get(key);
  if (!pending) {
    pending = getJson(`${dirOf(url)}${entry.file}`)
      .then((snapshot) => { loaded.set(key, snapshot); failedTerms.delete(key); })
      .catch((error) => { failedTerms.add(key); throw error; })
      .finally(() => loadingTerms.delete(key));
    loadingTerms.set(key, pending);
  }
  await pending;
  return index;
}

/** Every term the snapshot has seats for, oldest first. Empty until the index loads. */
export function seatsTerms() {
  return (index?.terms ?? []).map((t) => String(t.term));
}

/**
 * What is known about one term's seats, without waiting.
 *
 * "ready"    seats are in memory and seatsFor will answer
 * "loading"  a fetch is in flight, so ask again after loadSeats resolves
 * "missing"  the index has no such term, Barrett publishes nothing for it
 * "unknown"  the index is not loaded yet, or the term was never asked for
 *
 * "missing" is settled and "unknown" is not, which is the difference between
 * telling someone there are no seat counts for Summer and saying nothing yet.
 */
export function seatsStatus(term) {
  const key = String(term ?? "");
  if (loaded.has(key)) return "ready";
  if (loadingTerms.has(key)) return "loading";
  if (!index) return indexLoading ? "loading" : "unknown";
  return entryFor(key) ? "unknown" : "missing";
}

/**
 * True when this term's seats were asked for and did not arrive, so nothing
 * can be said about how full anything is. A term the index does not list is an
 * answer, not a failure, and reads false here.
 */
export function seatsFailed(term) {
  return indexFailed || failedTerms.has(String(term ?? ""));
}

/** The term code once its seats are loaded and readable, or null. */
export function seatsTerm(term) {
  return seatsStatus(term) === "ready" ? String(term) : null;
}

/**
 * The date Barrett last refreshed one term, for labelling the numbers as dated.
 * Known as soon as the index is, before that term's seats are fetched.
 *
 * A term is needed. Barrett rebuilds a live term nightly but freezes a term
 * once it is over, so the dates differ: on 2026-08-18 Autumn 2026 was that
 * day, Summer 2026 was 2026-07-29 and Spring 2026 was 2026-04-27. There is no
 * one date for the snapshot, and stamping Autumn's onto Spring's numbers would
 * claim a freshness they do not have.
 */
export function seatsUpdated(term) {
  return entryFor(term)?.sourceUpdated ?? null;
}

/**
 * Seats for one section, or null when unknown. Never waits, since this is
 * called during render.
 *
 * Null covers every way seats can be unknown, and a term still loading is one
 * of them. That is deliberate: the alternative is answering from the term that
 * happens to be in memory, which is exactly the confidently wrong number the
 * term guard exists to prevent. Callers redraw when loadSeats resolves.
 */
export function seatsFor(classNumber, term) {
  if (!term) return null;
  const row = loaded.get(String(term))?.sections?.[String(classNumber)];
  if (!Array.isArray(row) || row.length < 2) return null;

  const [enrolled, limit, waitlist = 0] = row;
  if (typeof enrolled !== "number" || typeof limit !== "number") return null;

  // A capacity of zero is not a section with no seats, it is a section whose
  // capacity is not published. 8.1% of the snapshot looks like this, often as
  // [0, 0, 1]: no stated limit but someone already waiting. Rendering it as
  // 0/0 reads as open, which is the opposite of the truth.
  if (limit <= 0) return null;

  return {
    enrolled,
    limit,
    waitlist,
    full: limit > 0 && enrolled >= limit,
  };
}

/**
 * The instructor listing Barrett publishes for one section, or an empty list.
 *
 * Barrett writes compact names such as `P.Bucci` and can list several with a
 * comma. A parenthesized suffix is its role: TA and graduate assistants are
 * not promoted to primary instructors. Old snapshots have only three fields,
 * so this naturally reads as absent until the nightly refresh writes the new
 * column.
 */
export function instructorsFor(classNumber, term) {
  if (!term) return [];
  const raw = loaded.get(String(term))?.sections?.[String(classNumber)]?.[3];
  if (typeof raw !== "string" || !raw.trim()) return [];

  return raw.split(/,\s+/).map((listing) => {
    const match = /^(.+?)(?:\s+\(([^)]+)\))?$/.exec(listing.trim());
    const compact = match?.[1]?.trim() ?? "";
    if (!compact) return null;
    const dot = compact.indexOf(".");
    const name = dot > 0 ? `${compact.slice(0, dot + 1)} ${compact.slice(dot + 1)}` : compact;
    const code = match?.[2]?.trim().toUpperCase() ?? "";
    return {
      displayName: name,
      email: null,
      // An unqualified name is the primary listing. Preserve every explicit
      // Barrett role (TA, SI, GR, GY, LA, GS...) so none is accidentally
      // promoted merely because a new code appeared upstream.
      role: code || "PI",
      source: "barrett",
    };
  }).filter(Boolean);
}

/**
 * Add Barrett's earlier instructor assignment to sections for which Ohio
 * State has not published a primary instructor yet. The fallback lives on the
 * section instead of being spliced into a fake meeting, so it cannot invent a
 * time or room. Returns new entries and sections; the API response stays
 * untouched for cached searches and tests.
 */
export function withSeatInstructors(entries, term) {
  return (entries ?? []).map((entry) => ({
    ...entry,
    sections: (entry.sections ?? []).map((section) => {
      const apiPeople = (section.meetings ?? []).flatMap((meeting) => meeting?.instructors ?? []);
      if (apiPeople.some((person) => person?.role === "PI" && person?.displayName?.trim())) return section;
      // This feature fills the professor assignment. Barrett also names TAs
      // and graduate assistants, but adding those beside an API-published TA
      // can duplicate the same person in compact and full-name forms.
      let fallbackInstructors = instructorsFor(section.classNumber, term)
        .filter((person) => person.role === "PI");
      // A surname match is a guess, so it only fills a blank. Ohio State naming a
      // TA is an answer: adding the course's professor to it listed him as
      // teaching seven labs he does not teach. A TA with the name left out is the
      // same answer: where the name came later, the match was wrong 3 times in 4.
      const answered = apiPeople.some((person) => person?.displayName?.trim() || (person?.role && person.role !== "PI"));
      if (!fallbackInstructors.length && !answered) {
        fallbackInstructors = recoveredInstructors(entry.course, section, term);
      }
      return fallbackInstructors.length ? { ...section, fallbackInstructors } : section;
    }),
  }));
}

// Both directions of a term's packages, built once per term. The snapshot
// stores each one parent first, which is where the direction lives. A section
// can sit under two parents, so the child side is a list.
function linksFor(term) {
  if (links.has(term)) return links.get(term);
  const snapshot = loaded.get(term);
  if (!snapshot) return null;

  const enrolls = new Map();
  const enrolledBy = new Map();
  for (const group of snapshot.groups ?? []) {
    const [parent, ...children] = (group ?? []).map(String);
    if (!parent || !children.length) continue;
    enrolledBy.set(parent, children);
    for (const child of children) {
      if (!enrolls.has(child)) enrolls.set(child, []);
      enrolls.get(child).push(parent);
    }
  }

  const built = { enrolls, enrolledBy };
  links.set(term, built);
  return built;
}

/**
 * The rest of the registration one section belongs to, or null.
 *
 * `enrolls` is what signing up for this section also signs you up for, and
 * `enrolledBy` is the sections that sign you up for this one. OSU's own API
 * cannot answer this: every CSE 2221 section claims the same partner, so
 * Barrett's autoenroll column is the pairing ProfScout reads.
 *
 * Null is unknown, exactly as in seatsFor. A term still loading, a snapshot
 * written before groups existed, and a section Barrett names no partner for all
 * read the same, because none of them is evidence that a section stands alone.
 */
export function linkedTo(classNumber, term) {
  const key = String(classNumber ?? "");
  const built = key ? linksFor(String(term ?? "")) : null;
  if (!built) return null;

  const enrolls = built.enrolls.get(key) ?? [];
  const enrolledBy = built.enrolledBy.get(key) ?? [];
  if (!enrolls.length && !enrolledBy.length) return null;
  // Copies, as in seatsFor: these arrays are the cached index itself.
  return { enrolls: [...enrolls], enrolledBy: [...enrolledBy] };
}

/**
 * Is every way into this section full?
 *
 * Yes only when Barrett publishes a capacity for all of them, every one is full,
 * and their enrolled counts add up to this section's own, which means every
 * student in it arrived through one of the sections listed. Barrett lists fewer
 * sections than the API does, so a lecture holding more students than its listed
 * labs account for has a way in Barrett never named, and calling it unreachable
 * would be a guess. MATH 1151 lecture 17826 fails this twice over: one of its
 * six recitations is 12/33, and two publish no capacity at all.
 */
function everyWayInFull(seats, ways, term) {
  if (!seats || !ways?.length) return false;
  let enrolled = 0;
  for (const way of ways) {
    const waySeats = seatsFor(way, term);
    if (!waySeats?.full) return false;
    enrolled += waySeats.enrolled;
  }
  return enrolled === seats.enrolled;
}

/**
 * Can nobody register for this section, whatever its own row says?
 *
 * Either a section it auto-enrolls you into is full, so its own free seats
 * cannot be taken, or every listed way in is full. One function because the
 * list, the row and the detail pane each answered a different half of it:
 * "hide full" dropped a lecture no recitation could get you into while the row
 * badged that same lecture as newly opened.
 */
export function unreachable(classNumber, term) {
  const linked = linkedTo(classNumber, term);
  if (!linked) return false;
  // True whatever this section's own capacity is, including unpublished.
  if (linked.enrolls.some((n) => seatsFor(n, term)?.full)) return true;
  return everyWayInFull(seatsFor(classNumber, term), linked.enrolledBy, term);
}

function freeSeats(classNumber, term) {
  const seats = seatsFor(classNumber, term);
  // An over-enrolled section has no seats left, not negative seats.
  return seats ? Math.max(0, seats.limit - seats.enrolled) : null;
}

/**
 * The seats a student can actually take in one section, or null when unknown.
 *
 * That is the scarcest link in the registration it belongs to. A lecture with
 * 59 free seats whose recitations have 1 between them has 1 seat. The ways in
 * only count when they account for everyone in the section, for the reason
 * everyWayInFull gives.
 */
export function openSeats(classNumber, term) {
  const own = freeSeats(classNumber, term);
  if (own == null) return null;
  if (unreachable(classNumber, term)) return 0;
  const linked = linkedTo(classNumber, term);
  let least = own;
  for (const partner of linked?.enrolls ?? []) {
    const free = freeSeats(partner, term);
    if (free != null && free < least) least = free;
  }
  const ways = (linked?.enrolledBy ?? []).map((way) => seatsFor(way, term));
  if (ways.length && ways.every(Boolean)
    && ways.reduce((sum, way) => sum + way.enrolled, 0) === seatsFor(classNumber, term).enrolled) {
    least = Math.min(least, ways.reduce((sum, way) => sum + Math.max(0, way.limit - way.enrolled), 0));
  }
  return least;
}

/**
 * The seats a student can take across several sections, or null when none are
 * known. A lab that enrolls you into a lecture in the same list is that
 * lecture's seat, not another one.
 */
export function openSeatsAcross(sections, term) {
  const free = new Map(sections.map((section) => [String(section.classNumber), openSeats(section.classNumber, term)]));
  let total = null;
  for (const [number, seats] of free) {
    if (seats == null) continue;
    if (linkedTo(number, term)?.enrolls.some((parent) => free.get(parent) != null)) continue;
    total = (total ?? 0) + seats;
  }
  return total;
}

/** Is every one of these sections known to have no seat left? Unknown is not full. */
export function allFull(sections, term) {
  return sections.length > 0 && sections.every((section) => openSeats(section.classNumber, term) === 0);
}

/**
 * How many sections a term covers, for the landing screen.
 *
 * Answers from the index, so it is available as soon as the 361-byte index
 * lands rather than waiting for that term's seats.
 */
export function seatsSectionCount(term) {
  return entryFor(String(term ?? ""))?.sections ?? 0;
}
