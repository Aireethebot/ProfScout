# How ProfScout works

A plain-English tour of the code, for anyone reading it for the first time.

## The big picture

ProfScout is a static website. There is no server of its own: GitHub Pages hosts the files, and the
browser does all the work.

1. **Live data** comes straight from Ohio State's public class API (`js/api.js`). Every search asks OSU
   for the current sections, times, rooms and instructors.
2. **Saved data** lives in `data/`. These are snapshots that a GitHub job refreshes once per term:
   ratings, the course catalog, instructor photos. Seat counts refresh every day while students are
   picking classes and every Monday otherwise (`scripts/seat-season.mjs` has the dates). The browser can't get these live
   (some sites block it), so they are fetched ahead of time and stored as JSON.
3. **Grades** come from a public records request and are in `data/grades.json` and `data/grades/`.

## What happens when you search

1. You type in the search box (`js/command-search.js`). Suggestions come from a local index
   (`js/search-index.js`), so they show up instantly.
2. Pressing Enter runs the search in `js/app.js`, which calls OSU (`js/api.js`).
3. The raw results are cleaned up (`js/rank.js`), then filtered (`js/filters.js`) and sorted
   (`js/sort.js`) using the snapshots: seats (`js/seats.js`), ratings (`js/ratings.js`) and grades
   (`js/grades.js`).
4. The list is drawn (`js/render.js`), or the week grid (`js/calendar.js`) if you are in Calendar view.
5. Clicking a section opens the side panel (`js/detail.js`).

## Saving and planning

- **Schedule tab:** sections you save are kept in your browser (`js/schedule.js`) and can be shared
  as a link (`js/deeplink.js`) or exported to your calendar (`js/ics.js`).
- **Plan tab:** you list courses and limits (`js/generator-render.js`), and the planner
  (`js/generator.js`) tries combinations and ranks the ones that fit.

## Keeping data fresh

- `.github/workflows/new-term.yml` runs every Monday. If OSU has opened a new term, it runs every
  snapshot job once: courses, seats, ratings, photos, instructors.
- The scripts that do the fetching are in `scripts/` (`fetch-*.mjs`, `fetch-instructors.py`).
- Each new term, add its no-class days (breaks, holidays) to `NO_CLASS_DAYS` in `js/ics.js`.

## Tests

`npm test` runs more than 900 tests in `tests/`. They load the real `index.html` into a fake browser,
so they check the page the way a student uses it.

## Where to start reading

Start with the "In plain English" note at the top of each file in `js/`. Then `js/app.js` shows how
they connect.
