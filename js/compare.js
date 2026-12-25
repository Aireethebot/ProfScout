// In plain English: The "Compare profs" table: every instructor for a course side by side (open seats, GPA,
// rating, difficulty). It highlights the best in each column and lets you sort by any column.
//
// Side by side: every instructor teaching a course, on the numbers that decide
// which section to take. Built from the same lookups the rows use, so nothing
// here can disagree with the list under it.

import { ratingFor } from "./ratings.js";
import { gradesFor } from "./grades.js";
import { allFull, openSeatsAcross } from "./seats.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** One row per instructor group: the stats for the compare table. */
export function compareRows(groups, course, term) {
  return groups.map((group) => {
    // A rating or a GPA belongs to one person. A team gets a dash, as in the
    // detail pane, rather than its first member's numbers.
    const person = group.people.length === 1 ? group.people[0] : null;
    const rating = person ? ratingFor(person) : null;
    const grade = person ? gradesFor(person, course) : null;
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
      open: openSeatsAcross(group.sections, term),
      full: allFull(group.sections, term),
    };
  });
}

// Best value per column, and which way is better. Thin ratings (under 5) never win.
// Open seats comes first: it decides whether the rest matters at all. It can be
// sorted but never wins, since more empty seats does not mean a better professor.
const COLUMNS = [
  { key: "open", label: "Open seats", better: "high", wins: false, fmt: (r) => String(r.open) },
  { key: "gpa", label: "Avg GPA", better: "high", fmt: (r) => r.gpa.toFixed(2), note: (r) => `${r.gradeCount.toLocaleString()} grades` },
  { key: "rating", label: "Rating", better: "high", fmt: (r) => `${r.rating.toFixed(1)}`, note: (r) => `${r.ratingCount} reviews`, eligible: (r) => r.ratingCount >= 5 },
  { key: "difficulty", label: "Difficulty", better: "low", fmt: (r) => r.difficulty.toFixed(1), eligible: (r) => r.ratingCount >= 5 },
  { key: "again", label: "Take again", better: "high", fmt: (r) => `${r.again}%`, eligible: (r) => r.ratingCount >= 5 },
  { key: "sections", label: "Sections", better: null, fmt: (r) => String(r.sections) },
];

/** Every section known to be full, while someone else teaching the course has seats. */
export function isClosed(row, rows) {
  return Boolean(row.full) && rows.some((r) => r.open > 0);
}

/**
 * The best value in each column. An instructor whose sections are all full
 * can't win while another one still has seats: the best GPA is no use to a
 * student who can't get in.
 */
export function winners(rows) {
  const best = {};
  for (const col of COLUMNS) {
    if (!col.better || col.wins === false) continue;
    const pool = rows.filter((r) => r[col.key] != null && (!col.eligible || col.eligible(r)) && !isClosed(r, rows));
    if (pool.length < 2) continue;
    const pick = col.better === "high" ? Math.max(...pool.map((r) => r[col.key])) : Math.min(...pool.map((r) => r[col.key]));
    best[col.key] = pick;
  }
  return best;
}

/** Rows sorted best-first on one column. Unknown values go last, then anyone who is full. */
export function sortRows(rows, key) {
  const col = COLUMNS.find((c) => c.key === key);
  if (!col) return rows;
  const sign = col.better === "low" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const closed = Boolean(a.full) - Boolean(b.full);
    if (closed) return closed;
    if (a[key] == null) return b[key] == null ? 0 : 1;
    if (b[key] == null) return -1;
    return sign * (a[key] - b[key]);
  });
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
  const body = el("tbody");
  let sortedBy = "";

  const paintBody = () => {
    const ordered = sortedBy ? sortRows(rows, sortedBy) : rows;
    body.replaceChildren(...ordered.map((row) => {
      const tr = el("tr");
      if (isClosed(row, rows)) {
        tr.classList.add("is-closed");
        tr.title = "No open seats";
      }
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
          if (col.key in best && row[col.key] === best[col.key] && (!col.eligible || col.eligible(row)) && !isClosed(row, rows)) {
            td.classList.add("is-best");
            td.title = "Best in this course";
          }
        }
        tr.append(td);
      }
      return tr;
    }));
  };

  for (const col of COLUMNS) {
    const th = el("th");
    if (col.better) {
      const sort = el("button", "compare-sort", col.label);
      sort.type = "button";
      sort.title = `Sort by ${col.label.toLowerCase()}, best first`;
      sort.addEventListener("click", () => {
        sortedBy = col.key;
        for (const other of hr.children) other.removeAttribute("aria-sort");
        th.setAttribute("aria-sort", col.better === "low" ? "ascending" : "descending");
        paintBody();
      });
      th.append(sort);
    } else {
      th.textContent = col.label;
    }
    hr.append(th);
  }
  for (const th of hr.children) th.setAttribute("scope", "col");
  head.append(hr);
  table.append(head);
  paintBody();
  table.append(body);
  scroller.append(table);
  wrap.append(scroller);
  wrap.append(el("p", "compare-foot", "Highlighted is the best GPA, rating, difficulty and take again among instructors with open seats. Click a heading to sort. Ratings with fewer than 5 reviews can't win. GPA is this course's historical average for that instructor."));
  return wrap;
}
