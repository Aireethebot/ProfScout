<p align="center"><img src="favicon.svg" width="96" alt="ProfScout logo: a buckeye nut with a green leaf"></p>

<h1 align="center">ProfScout</h1>

<p align="center"><b>Pick your Ohio State classes knowing who teaches them.</b><br>
Real grade history, student ratings and seat counts, all in one search.</p>

<p align="center">
  <a href="https://github.com/Aireethebot/ProfScout/actions/workflows/test.yml"><img src="https://github.com/Aireethebot/ProfScout/actions/workflows/test.yml/badge.svg?branch=main" alt="Test status"></a>
  <a href="https://aireethebot.github.io/ProfScout/"><img src="https://img.shields.io/badge/site-live-2ea44f" alt="Live site"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://aireethebot.github.io/ProfScout/"><img src="docs/screenshots/demo.gif" width="820" alt="Searching CSE 2221, opening a professor's grade history, then switching to the calendar"></a><br>
  <a href="https://aireethebot.github.io/ProfScout/"><b>Open ProfScout</b></a>
</p>

## What is this?

When you sign up for classes at Ohio State, the information you want is spread
across different sites. Class times are in one place, professor ratings are in
another, and past grades are hard to find at all.

ProfScout puts them on one page. Search a class and you can see:

- **Who teaches it**, and how students rated them
- **What grades** past students got with that professor, where records exist
- **How many seats** were open at the last update
- **Which sections fit together** without overlapping

It is free, and you don't need an account.

## How to use it

1. **Search.** Press Ctrl+K (Cmd+K on a Mac) and type a class like `CSE 2221`, a subject, or a professor's name. Small typos are fine.
2. **Compare.** Sections are grouped by professor. Click one to see their grades, ratings and seats.
3. **Save.** Press **Save** on the sections you like. They go into your schedule, which stays in your browser.
4. **Plan.** Or list the classes you need and let ProfScout build schedules for you.

## See the week and the grades together

![The calendar view of CSE 2221 next to one professor's grade history, with a bar for each letter grade.](docs/screenshots/calendar-and-grades.png)

The calendar shows every section of a class. A green edge means open seats, red
means full, and gray means the count is not known. The panel on the right shows
the professor's average GPA, how many students got an A or A-, and the share of
every letter grade.

## Let it build your schedule

![The schedule builder with three courses added, showing the best of 25 schedules with no conflicts.](docs/screenshots/planner.png)

Add your classes, say when you don't want class, and say how important each
thing is to you: open seats, ratings, later starts, earlier finishes or shorter
gaps. ProfScout keeps lectures with their labs and ranks the schedules that work.

## Check your final week

![A saved schedule of three classes laid out Monday to Friday with no time conflicts.](docs/screenshots/my-schedule.png)

Your saved classes appear on one calendar, with a warning if any overlap. You can
share it as a link or add it to your own calendar app.

## How it works

ProfScout is a plain website with no server of its own. Your browser does the work.

```mermaid
flowchart LR
  A["Ohio State class search<br>(live)"] --> D["ProfScout<br>in your browser"]
  B["Grades<br>(public records)"] --> D
  C["Ratings and seats<br>(saved snapshots)"] --> D
  D --> E["Search and compare"]
  D --> F["Calendar"]
  D --> G["Schedule builder"]
```

| What you see | Where it comes from | How fresh it is |
|---|---|---|
| Class times, rooms, professors | Ohio State's public class search | Live |
| Grades | Public records request 27-0272 | Spring 2018 through Spring 2026 |
| Ratings | RateMyProfessors | Saved once per term |
| Seats | Barrett's OSU schedule pages | Saved daily around registration and the start of a term, weekly otherwise, with the date shown |

The grades cover **92,242 classes** and **8,419 instructor names**. For a tour of the
code in plain English, read [How ProfScout works](docs/HOW-IT-WORKS.md).

## Good to know

- **Seat counts are not live.** Check Ohio State's site before you enroll.
- **Past grades are not a prediction.** They show how earlier classes went, not how you will do.
- **Some professors have no rating or grades.** That means we don't have the data, not that they are bad.
- **Columbus campus only**, for the terms Ohio State has open for search.

## Run it yourself

```bash
git clone https://github.com/Aireethebot/ProfScout.git
cd ProfScout
python -m http.server 8000   # then open http://localhost:8000
npm test                     # optional, needs Node 22 and Python 3
```

There is nothing to install and it costs nothing to run.

## Use it with an AI agent

ProfScout also runs as an MCP server, so Claude Code or another agent can search classes, read grades and ratings, and build schedules for you. See [mcp/README.md](mcp/README.md).

## For developers

- **No build step.** Plain HTML, CSS and JavaScript modules, hosted on GitHub Pages.
- **No dependencies on the site.** No framework, icon CDN or outside scripts.
- **Data updates itself.** GitHub Actions refreshes the saved snapshots and refuses data that looks broken.
- **Checked on every push.** Over 850 tests run with Node's built-in test runner, and ESLint checks the code.

New to the code? Start with [How ProfScout works](docs/HOW-IT-WORKS.md). Commits follow
[Conventional Commits](https://www.conventionalcommits.org/), for example
`fix(planner): skip linked sections osu does not list`.

### Repo layout

```
index.html            the whole page
css/finder.css        shared calendar, schedule and filter primitives
css/workspace.css     the workspace, command palette and responsive design
css/fonts.css         the three families, self hosted
css/refresh.css       card layout, brand, theme switch and compare table
assets/fonts/         the woff2 files and their licenses
js/
  app.js              wiring, state, URL sync
  command-search.js   Ctrl/Cmd+K palette, live professor photo enrichment
  search-index.js     bounded fuzzy ranking and deliberate name matching
  icons.js            local SVG icons
  api.js              client for OSU's class API
  rank.js             merging, scoring, splitting results
  render.js           list view, grouped by instructor
  compare.js          side-by-side instructor table for a course
  ics.js              schedule export as an .ics calendar file
  theme.js            light, dark or system theme switch
  calendar.js         week grid
  schedule.js         saved sections, sharing and conflict detection
  friends.js          friends' schedules beside yours: shared classes and free time
  generator.js        linked packages, conflict search and schedule scoring
  generator-render.js automatic builder controls and ranked choices
  detail.js           right pane
  filters.js          client-side filtering
  sort.js             ordering by rating, difficulty, seats or start time
  deeplink.js         the page state a link carries, and its section
  ratings.js          RMP snapshot and name matching
  grades.js           historical grades, full-name matching and subject archives
  headshots.js        which instructors have a photo, and the initials fallback
  seats.js            Barrett snapshot and the term guard
  instructors.js      dated PeopleSoft surname matches and professor discovery
  trend.js            what moved between two seat snapshots
  courses.js          lazily loaded course index
  format.js           days, times, units, names
  hit.js              one page-view ping, off until the worker has an address
  analytics.js        the one place the worker URL lives
scripts/              the snapshot jobs, and the records import
mcp/                  the MCP server for AI agents
data/                 the snapshots, committed
docs/                 what OSU's API, Barrett's schedule and the records get wrong
tests/                node:test, zero dependencies
wireframes/           three layouts considered first
analytics/            the page-view counter, a Cloudflare Worker
```

### Details

<details>
<summary><b>Where the grade records come from</b></summary>

Ohio State fulfilled public records request **27-0272** on November 4, 2026:
25 Excel workbooks, **Spring 2018 through Spring 2026**. ProfScout includes
92,242 distinct Columbus classes associated with 8,419 normalized instructor
names. SEI evaluation data is still pending.

Every source row reconciles to its enrollment total. EN (non-attendance) counts
as E for GPA; withdrawals and other non-letter marks stay outside the mean.
Whole classes under 10 students and classes taught by student instructors were
omitted by OSU. Team-taught outcomes are labeled. The files contain names without
emails, so matching uses full names and refuses ambiguous abbreviated matches.
These are past cohort outcomes, not predictions of an individual student's grade.

The global identity index is small. History is split by subject, fetched only
for a searched subject or an opened section. To rebuild from the original XLSX
attachments (Python standard library only):

```bash
python scripts/import-grade-records.py .local/grade-records
```

Original files remain preserved locally. The committed provenance records their
SHA-256 hashes, row counts and coverage. See [grade methodology](docs/osu-grades.md).

</details>

<details>
<summary><b>Data sources and network requests</b></summary>

ProfScout runs on GitHub Pages, with no application server or build step. Ohio
State's class API serves live course and instructor information. When a primary
instructor is unpublished, ProfScout also checks a dated snapshot of OSU's public
PeopleSoft surname searches. A unique recent instructor identity within the
subject is required; ambiguous surnames stay unassigned. These matches are
labeled, refreshed when a new term opens, and expire after 300 days. See [instructor matching](docs/instructor-assignments.md).
When OSU opens a new term for class search, one GitHub job (checked every
Monday) snapshots RateMyProfessors ratings, Barrett's per-section seats, the course
catalog, the list of available OSU headshots and which top rated professors are
teaching (the home page's Student favorites). Grades come from the records
release. Filters work locally. Seats are also refreshed every day around registration and
the start of a term, and every Monday otherwise; they are a dated snapshot and can change.

Opening the page is at most 44 requests across two hosts: 43 files from this repo
and the term list from `content.osu.edu`. The budget includes HTML, four stylesheets,
up to three font files, 29 modules, the ratings snapshot, two seat files,
one instructor file, one favorites file and the favicon.

Opening search adds the local catalog, grade identity index and photo index.
Professor queries can make a debounced request to the OSU class API to discover
verified instructor addresses. Only matching people from the latest query can
enrich suggestions. Photos load from `opic.osu.edu` when OSU lists one. Class
searches request live sections and the grade archives of the subjects they list;
related subjects load when that list or a section is opened. Rating course counts
load on first detail. Failures stay retryable and ambiguous identities are not
guessed. No third-party fonts, icon CDN, or external JavaScript is used.

A page-view counter is built but not switched on, so the site collects no visit
data. Schedules, and friends added beside them, stay in this browser unless explicitly
shared from the optional schedule view.

</details>

<details>
<summary><b>Tests</b></summary>

The tests need no npm or Python packages. Optional live tests run only
with `FINDER_LIVE=1`. The linter is the one development tool to install:
`npm ci`, then `npm run lint`. Snapshot jobs refuse unexpectedly small or malformed data
instead of replacing a healthy snapshot.

</details>

<details>
<summary><b>Known limits</b></summary>

- Seats are a dated snapshot, so a section can fill before you search.
- Barrett covers fewer sections than the API, so some rows never show seats.
- Back steps through searches and closes the section pane. Filter changes
  and the saved plan update the current entry rather than adding one.
- A shared schedule refreshes each section separately, so a long schedule makes
  several requests to Ohio State when it opens.
- A filter that hides the open section closes it. One that keeps it on screen
  leaves it open.
- Columbus only, and only the three terms OSU's API exposes at a time.
- A section listed in two rooms of the same building at the same hour shows
  one of them.

</details>

## Credits

Class data from [Ohio State](https://classes.osu.edu/), seat counts from
[Barrett's schedule](https://www.asc.ohio-state.edu/barrett.3/schedule/), ratings from
[RateMyProfessors](https://www.ratemyprofessors.com/). Font licenses are in [assets/fonts](assets/fonts).

ProfScout is not affiliated with or endorsed by The Ohio State University.

MIT license. See [LICENSE](LICENSE).
