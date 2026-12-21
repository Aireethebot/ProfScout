// Prints new=true when OSU's class search lists a term that data/courses.json
// does not have yet, which is how a new semester's schedule "comes out".
// Used by .github/workflows/new-term.yml; the output line goes to $GITHUB_OUTPUT.
import { readFileSync } from 'node:fs';

const API = 'https://content.osu.edu/v2/classes/searchableTermsV2';

const res = await fetch(API, { headers: { accept: 'application/json' } });
if (!res.ok) throw new Error(`searchableTermsV2 answered ${res.status}`);
const body = await res.json();
const searchable = (Array.isArray(body?.data?.data) ? body.data.data : [])
  .filter((t) => t && typeof t === 'object' && t.classSearch === 'Y' && /^\d{4}$/.test(t.strm ?? ''))
  .map((t) => t.strm)
  .sort();
if (!searchable.length) throw new Error('searchableTermsV2 returned no terms');

const known = new Set(Object.keys(JSON.parse(readFileSync('data/courses.json', 'utf8')).terms ?? {}));
const fresh = searchable.filter((t) => !known.has(t));

console.error(`searchable: ${searchable.join(' ')}; indexed: ${[...known].sort().join(' ')}; new: ${fresh.join(' ') || 'none'}`);
console.log(`new=${fresh.length > 0}`);
console.log(`terms=${fresh.join(' ')}`);
