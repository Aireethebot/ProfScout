// Lists every JS module index.html pulls in through static imports, so
// index.html can preload them all at once instead of discovering them one
// level at a time. tests/modulepreload.test.js keeps the two in sync.
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';

const IMPORT = /^\s*(?:import|export)\s(?:[^;'"]*?\sfrom\s)?\s*['"](\.[^'"]+)['"]/gm;

export function moduleGraph(entries = ['js/app.js', 'js/hit.js']) {
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const m of readFileSync(file, 'utf8').matchAll(IMPORT)) walk(posix.join(posix.dirname(file), m[1]));
  };
  entries.forEach(walk);
  return [...seen].filter((f) => !entries.includes(f)).sort();
}

if (import.meta.url === `file:///${process.argv[1].replaceAll('\\', '/')}` || process.argv[1]?.endsWith('module-graph.mjs')) {
  for (const f of moduleGraph()) console.log(`  <link rel="modulepreload" href="${f}">`);
}
