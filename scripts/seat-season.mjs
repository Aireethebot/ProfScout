// Prints run=true on the days seat counts are worth refreshing. Used by
// .github/workflows/seats-daily.yml; the output line goes to $GITHUB_OUTPUT.
//
// Daily while students are picking classes, Mondays the rest of the year. The
// Monday run also keeps the repo active: GitHub switches off scheduled jobs
// after 60 days without a commit.
//
// The dates are the same every year, set a little wider than the registrar's:
// https://registrar.osu.edu/student-hub/course-enrollment-information/enrollment-appointment-windows/
import { pathToFileURL } from 'node:url';

// Month and day, both ends included.
export const SEASONS = [
  ['12-10', '12-31', 'before Spring starts'],
  ['01-01', '01-25', 'the first two weeks of Spring'],
  ['02-20', '04-25', 'Summer and Autumn registration'],
  ['05-03', '05-22', 'the start of Summer'],
  ['08-10', '09-07', 'the start of Autumn'],
  ['10-15', '11-25', 'Spring registration'],
];

/** Why today is a day to run, or null when it is not. */
export function reasonToRun(now = new Date()) {
  // The day in Columbus, as YYYY-MM-DD.
  const day = now.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const season = SEASONS.find(([from, to]) => day.slice(5) >= from && day.slice(5) <= to);
  if (season) return season[2];
  return new Date(`${day}T12:00:00Z`).getUTCDay() === 1 ? 'the weekly run' : null;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const reason = reasonToRun();
  console.error(reason ? `Refreshing seats: ${reason}.` : 'Not a busy time for registration. Next run is Monday.');
  console.log(`run=${Boolean(reason)}`);
}
