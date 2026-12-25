// Prints new=true when OSU's class search lists a term that data/courses.json
// does not have yet, which is how a new semester's schedule "comes out".
// Used by .github/workflows/new-term.yml; the output line goes to $GITHUB_OUTPUT.
import { readFileSync } from 'node:fs';

const API = 'https://content.osu.edu/v2/classes/searchableTermsV2';

// OSU's endpoint answers 503 now and then, so wait and ask again before failing.
// Seconds between tries, about 15 minutes in total.
const WAITS = (process.env.TERM_RETRY_SECONDS ?? '30,60,120,240,450').split(',').map(Number);

const searchableIn = (body) => (Array.isArray(body?.data?.data) ? body.data.data : [])
  .filter((t) => t && typeof t === 'object' && t.classSearch === 'Y' && /^\d{4}$/.test(t.strm ?? ''))
  .map((t) => t.strm)
  .sort();

async function getTerms() {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(API, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`searchableTermsV2 answered ${res.status}`);
      const listed = searchableIn(await res.json());
      if (!listed.length) throw new Error('searchableTermsV2 returned no terms');
      return listed;
    } catch (err) {
      if (attempt >= WAITS.length) throw err;
      console.error(`${err.message}; trying again in ${WAITS[attempt]}s`);
      await new Promise((done) => setTimeout(done, WAITS[attempt] * 1000));
    }
  }
}

const searchable = await getTerms();

const known = new Set(Object.keys(JSON.parse(readFileSync('data/courses.json', 'utf8')).terms ?? {}));
const fresh = searchable.filter((t) => !known.has(t));

console.error(`searchable: ${searchable.join(' ')}; indexed: ${[...known].sort().join(' ')}; new: ${fresh.join(' ') || 'none'}`);
console.log(`new=${fresh.length > 0}`);
console.log(`terms=${fresh.join(' ')}`);
