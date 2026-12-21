// Side by side: every instructor teaching a course, on the numbers that decide
// which section to take. Built from the same lookups the rows use, so nothing
// here can disagree with the list under it.

import { instructorsOf } from "./format.js";
import { ratingFor } from "./ratings.js";
import { gradesFor } from "./grades.js";
import { seatsFor, unreachable } from "./seats.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** One row per instructor group: the stats for the compare table. */
export function compareRows(groups, course, term) {
  return groups.map((group) => {
    const person = group.people[0] ?? { name: group.key };
    const rating = group.people.length ? ratingFor(person.name) : null;
    const grade = group.people.length ? gradesFor(person, course) : null;
    let open = 0;
    let known = false;
    for (const section of group.sections) {
      const seats = seatsFor(section.classNumber, term);
      if (!seats) continue;
      known = true;
      if (!seats.full && !unreachable(section.classNumber, term)) open += Math.max(0, seats.limit - seats.enrolled);
    }
    return {
      name: group.key,
      firstClass: String(group.sections[0]?.classNumber ?? ""),
      gpa: grade ? grade.gpa : null,
      gradeCount: grade ? grade.n : 0,
      rating: rating ? Number(rating.avgRating) : null,
      ratingCount: rating ? rating.numRatings : 0,
      difficulty: rating && rating.avgDifficulty != null ? Number(rating.avgDifficulty) : null,
      again: rating && rating.wouldTakeAgainPercent != null && rating.wouldTakeAgainPercent >= 0
        ? Math.round(rating.wouldTakeAgainPercent) : null,
      sections: group.sections.length,
      open: known ? open : null,
    };
  });
}

// Best value per column, and which way is better. Thin ratings (under 5) never win.
const COLUMNS = [
  { key: "gpa", label: "Avg GPA", better: "high", fmt: (r) => r.gpa.toFixed(2), note: (r) => `${r.gradeCount.toLocaleString()} grades` },
  { key: "rating", label: "Rating", better: "high", fmt: (r) => `${r.rating.toFixed(1)}`, note: (r) => `${r.ratingCount} reviews`, eligible: (r) => r.ratingCount >= 5 },
  { key: "difficulty", label: "Difficulty", better: "low", fmt: (r) => r.difficulty.toFixed(1), eligible: (r) => r.ratingCount >= 5 },
  { key: "again", label: "Take again", better: "high", fmt: (r) => `${r.again}%`, eligible: (r) => r.ratingCount >= 5 },
  { key: "sections", label: "Sections", better: null, fmt: (r) => String(r.sections) },
  { key: "open", label: "Open seats", better: "high", fmt: (r) => String(r.open) },
];

function winners(rows) {
  const best = {};
  for (const col of COLUMNS) {
    if (!col.better) continue;
    const pool = rows.filter((r) => r[col.key] != null && (!col.eligible || col.eligible(r)));
    if (pool.length < 2) continue;
    const pick = col.better === "high" ? Math.max(...pool.map((r) => r[col.key])) : Math.min(...pool.map((r) => r[col.key]));
    best[col.key] = pick;
  }
  return best;
}

export function renderCompare(groups, course, term) {
  const rows = compareRows(groups, course, term);
  const best = winners(rows);
  const wrap = el("div", "compare");
  const scroller = el("div", "compare-scroll");
  const table = el("table", "compare-table");
  table.append(el("caption", "visually-hidden", `Instructors for ${course.subject} ${course.catalogNumber}, compared`));
  const head = el("thead");
  const hr = el("tr");
  hr.append(el("th", null, "Instructor"));
  for (const col of COLUMNS) hr.append(el("th", null, col.label));
  for (const th of hr.children) th.setAttribute("scope", "col");
  head.append(hr);
  table.append(head);

  const body = el("tbody");
  for (const row of rows) {
    const tr = el("tr");
    const nameCell = el("th");
    nameCell.setAttribute("scope", "row");
    const open = el("button", "teacher-open compare-name", row.name);
    open.type = "button";
    open.dataset.openClass = row.firstClass;
    nameCell.append(open);
    tr.append(nameCell);
    for (const col of COLUMNS) {
      const td = el("td");
      if (row[col.key] == null) {
        td.append(el("span", "compare-none", "–"));
      } else {
        td.append(el("span", "compare-value", col.fmt(row)));
        if (col.note) td.append(el("span", "compare-note", col.note(row)));
        if (col.key in best && row[col.key] === best[col.key] && (!col.eligible || col.eligible(row))) {
          td.classList.add("is-best");
          td.title = "Best in this course";
        }
      }
      tr.append(td);
    }
    body.append(tr);
  }
  table.append(body);
  scroller.append(table);
  wrap.append(scroller);
  wrap.append(el("p", "compare-foot", "Highlighted is the best in each column. Ratings with fewer than 5 reviews can't win. GPA is this course's historical average for that instructor."));
  return wrap;
}
