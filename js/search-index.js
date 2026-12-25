// In plain English: The matching rules for the search box: exact matches first, then prefixes, then small typos.
//
// Local, deterministic search ranking. Every query word must match; a shared
// first name never makes a different professor a result.
export const normalizeSearch = (value) => String(value ?? '').normalize('NFKD')
  .replace(/\p{M}/gu, '').replace(/['‘’`]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** What students call the subject, which Ohio State's search does not know. */
export const readStats = (raw) => String(raw ?? '').replace(/^(\s*(?:\d{4}(?:\.\d+)?\s+)?)stats(?:(?=\s*\d)|[!?,;:.]*\s*$)/i, '$1STAT');

/** "cse2221" and "CSE 2221!" as "CSE 2221", and "stats" as its subject. Nothing else is touched. */
export function spaceCourseCode(raw) {
  return readStats(raw)
    .replace(/(^|\s)([A-Za-z]{2,8})(\d{3,4}(?:\.\d+)?[A-Za-z]*)(?=$|[\s!?,;:.])/g, '$1$2 $3')
    .replace(/(\d[A-Za-z]*)[!?,;:.]+(?=\s|$)/g, '$1');
}

/** "o brien" as "obrien", but not "o chem". Ohio State reads the lone letter as a word of its own and matches everything. */
export function joinSurname(raw) {
  return String(raw ?? '').replace(/^\s*(o) (?!chem)(\p{L}{3,})\s*$/iu, '$1$2');
}

/** The words of a name as "obrien" and as "o brien", since people type both. */
function nameWords(name) {
  return [...new Set([...normalizeSearch(name).split(' '), ...normalizeSearch(String(name ?? '').replace(/['‘’`]/g, ' ')).split(' ')])];
}

const NUMERALS = { 1: 'i', 2: 'ii', 3: 'iii', 4: 'iv' };

/** Does "calc 2" name this title? Titles write it Calculus II, and a lone 2 also starts 2153. */
export function namesPart(query, words) {
  const tokens = query.split(' ');
  const part = NUMERALS[tokens.pop()];
  // Right after the word it numbers: Calculus with Review II is not a second Calculus.
  return Boolean(part) && tokens.length > 0
    && words.some((word, at) => words[at + 1] === part && word.startsWith(tokens.at(-1)))
    && tokens.every((token) => words.some((word) => word.startsWith(token)));
}

function closeWord(a, b) {
  if (a === b || b.startsWith(a)) return true;
  // 1153 is not a misspelt 1150. It is another course.
  if (/\d/.test(a)) return false;
  if (a.length < 4 || Math.abs(a.length - b.length) > 1) return false;
  // One edit or one adjacent transposition, bounded by word length. Plain loops:
  // this runs for every word of every label that missed the cheap checks.
  if (a.length === b.length) {
    let first = -1;
    let second = -1;
    for (let i = 0; i < a.length; i++) {
      if (a[i] === b[i]) continue;
      if (first < 0) first = i;
      else if (second < 0) second = i;
      else return false;
    }
    return second < 0 || (second === first + 1 && a[first] === b[second] && a[second] === b[first]);
  }
  const short = a.length < b.length ? a : b;
  const long = a.length < b.length ? b : a;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  return short.slice(i) === long.slice(i + 1);
}

/**
 * Normalise every label once, so a keystroke only compares strings. The palette
 * holds about 12,000 courses and people; normalising all of them on every key
 * cost 0.2 to 1.3 s a keystroke on a slow phone.
 */
export function indexChoices(choices) {
  return choices.map((choice) => {
    const name = normalizeSearch(choice.label);
    return { choice, name, nameWords: name.split(' ').length, flat: name.replaceAll(' ', ''), words: [...`${name} ${normalizeSearch(choice.extra)}`.split(' '), ...(/['‘’`]/.test(choice.label) ? nameWords(choice.label) : [])] };
  });
}

/** Everything about the query that doesn't depend on the label, worked out once. */
function prepareQuery(q) {
  const flat = q.replaceAll(' ', '');
  return { q, flat, code: /^[a-z]+\d/.test(flat), tokens: q.split(' ') };
}

function scoreIndexed(query, item, fuzzy = true) {
  const { q, flat: qFlat, code, tokens } = query;
  const { name, flat, words } = item;
  if (name === q || flat === qFlat) return 1000;
  if (code && flat.startsWith(qFlat)) return 825;
  // A whole word beats the start of a longer one: Smith before Smitha.
  if (tokens.every((token) => words.indexOf(token) >= 0 && words.indexOf(token) < item.nameWords)) return 875 - name.length / 100;
  if (name.startsWith(q)) return 850 - name.length / 100;
  if (namesPart(q, words)) return 700 - name.length / 100;
  if (tokens.every((token) => words.some((word) => word.startsWith(token)))) return 650 - name.length / 100;
  if (fuzzy && tokens.every((token) => words.some((word) => closeWord(token, word)))) return 350 - name.length / 100;
  return 0;
}

export function searchScore(query, label, extra = '') {
  const q = normalizeSearch(query);
  if (!q) return 0;
  return scoreIndexed(prepareQuery(q), indexChoices([{ label, extra }])[0]);
}

/** Best matches first. Takes raw choices or the output of indexChoices. */
export function searchChoices(query, choices, limit = 9) {
  const normal = normalizeSearch(query);
  if (!normal) return [];
  const q = prepareQuery(normal);
  const indexed = choices.length && 'choice' in choices[0] && 'words' in choices[0] ? choices : indexChoices(choices);
  // Typo matches score 350 at most, below every exact or prefix match (650 and
  // up). When those already fill the list, the typo pass can't change it.
  let hits = [];
  for (const item of indexed) {
    const score = scoreIndexed(q, item, false);
    if (score > 0) hits.push({ ...item.choice, score });
  }
  if (hits.length < limit) {
    hits = [];
    for (const item of indexed) {
      const score = scoreIndexed(q, item);
      if (score > 0) hits.push({ ...item.choice, score });
    }
  }
  return hits.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label)).slice(0, limit);
}

/**
 * Is what was typed already whole, a subject, a surname, a course number, so
 * that Enter should search for exactly that? "smith" is; "calclus" and
 * "paolo buc" are not, and Enter takes the suggestion they lead to.
 */
export function isWholeQuery(query, hits) {
  const tokens = normalizeSearch(query).split(' ').filter(Boolean);
  if (tokens.some((token) => /^\d{4}$/.test(token))) return true;
  return hits.some((hit) => {
    const words = [...nameWords(hit.label), ...normalizeSearch(hit.extra).split(' ')];
    return tokens.every((token) => words.includes(token));
  });
}

/**
 * Does the query name this suggestion, rather than only its department? "comp
 * sci" matched the department of a professor called Na Li and opened her.
 */
export function namesIt(query, hit) {
  if (hit.kind !== 'person') return true;
  const words = normalizeSearch(hit.label).split(' ');
  return normalizeSearch(query).split(' ').some((token) => words.some((word) => closeWord(token, word)));
}

export function instructorMatches(name, query) {
  const words = nameWords(name);
  const tokens = normalizeSearch(query).split(' ').filter(Boolean);
  return tokens.length > 0 && tokens.every((token) => words.includes(token));
}
