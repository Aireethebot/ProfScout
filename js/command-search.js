// In plain English: The search box that opens with Ctrl+K. As you type it suggests courses and professors,
// using an index built once so each keypress stays fast.

import { loadCourses } from './courses.js';
import { loadGrades, gradeNameKey } from './grades.js';
import { loadRatings } from './ratings.js';
import { loadHeadshots, faceFor, initials } from './headshots.js';
import { searchAllPages } from './api.js';
import { instructorsOf } from './format.js';
import { indexChoices, isWholeQuery, namesIt, searchChoices, searchScore, spaceCourseCode } from './search-index.js';
import { icon } from './icons.js';
import { loadInstructorAssignments, recoveredPeople } from './instructors.js';

export function initCommandSearch() {
  const dialog = document.querySelector('#search-dialog');
  if (typeof dialog?.showModal !== 'function') return;
  const input = document.querySelector('#q');
  const term = document.querySelector('#term');
  const form = document.querySelector('#search');
  const launch = document.querySelector('#search-launch');
  const label = document.querySelector('#search-label');
  const options = document.querySelector('#search-options');
  const feedback = document.querySelector('#search-feedback');
  const people = new Map();
  // Each person's search fields, kept in step with `people` one entry at a time.
  const peopleIndex = new Map();
  let peopleVersion = 0;
  // A suggestion file did not load, so "no matches" would claim too much.
  let incomplete = false;
  let catalog = null, prepared = null, preparing = false, active = -1, current = [], generation = 0, timer = 0;
  let returnFocus = launch, closing = false, navigated = false;

  launch.querySelector('.search-launch-icon').replaceChildren(icon('search', 20));
  document.querySelector('#palette-search-icon').append(icon('search', 22));
  launch.querySelector('kbd').textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
  for (const [id, name] of [['rail-toggle', 'filter'], ['filter-close', 'close'], ['detail-back', 'close']]) {
    const button = document.querySelector(`#${id}`);
    button.replaceChildren(icon(name));
    if (id === 'rail-toggle') button.append(document.createTextNode('Filters'));
    button.title = button.getAttribute('aria-label') ?? 'Filters';
  }
  for (const [id, name, text] of [['view-list', 'list', 'List'], ['view-cal', 'calendar', 'Calendar'], ['view-plan', 'plan', 'Plan']]) {
    const button = document.querySelector(`#${id}`);
    button.replaceChildren(icon(name, 16), document.createTextNode(text));
  }
  const scheduleButton = document.querySelector('#view-schedule');
  scheduleButton.prepend(icon('calendar', 16));

  const TEACHING = 'Teaching this term';
  /** Someone found teaching in one term may not teach in the next. */
  function forgetTeaching() {
    for (const [key, entry] of people) {
      if (!entry.taughtIn || entry.taughtIn === term.value) continue;
      peopleVersion += 1;
      if (entry.before) { people.set(key, entry.before); peopleIndex.set(key, indexChoices([entry.before])[0]); }
      else { people.delete(key); peopleIndex.delete(key); }
    }
  }

  function remember(person, source) {
    const key = gradeNameKey(person.name);
    if (!key) return;
    const old = people.get(key);
    peopleVersion += 1;
    const teaching = source === TEACHING;
    const entry = { ...old, taughtIn: teaching ? term.value : '', before: teaching ? (old?.taughtIn ? old.before : old) : null, kind: 'person', label: person.name,
      extra: person.department ?? old?.extra ?? '', email: person.email ?? old?.email,
      detail: person.department || source || old?.detail || 'Professor' };
    people.set(key, entry);
    peopleIndex.set(key, indexChoices([entry])[0]);
  }

  async function prepare() {
    if (prepared) return prepared;
    preparing = true;
    feedback.textContent = 'Loading courses and professors…';
    prepared = Promise.allSettled([
      loadCourses().then((data) => { catalog = data; }),
      loadGrades().then((idx) => {
        for (const person of Object.values(idx?.meta?.instructors ?? {})) remember(person, 'Historical grade records');
      }),
      loadRatings().then((idx) => {
        for (const list of idx.byKey.values()) for (const p of list)
          remember({ name: `${p.firstName} ${p.lastName}`, department: p.department }, 'Student ratings');
      }),
      loadHeadshots(),
      loadInstructorAssignments().catch(() => null),
    ]).then((results) => {
      preparing = false;
      incomplete = results.some((r) => r.status === 'rejected');
      if (incomplete) prepared = null;
      // Build the search index now, while nobody is typing, not on the first key.
      indexed();
      if (dialog.open) render();
    });
    return prepared;
  }

  // Courses are indexed once per term. People are indexed as they arrive, so a
  // lookup that adds three professors doesn't re-index 12,000 labels.
  let courseIndex = null;
  let courseKey = '';
  let merged = null;
  let mergedKey = '';
  function indexed() {
    const key = `${term.value}|${catalog ? 1 : 0}`;
    if (!courseIndex || key !== courseKey) {
      forgetTeaching();
      const courses = [];
      for (const subject of catalog?.terms?.[term.value]?.subjects ?? []) {
        for (const [number, title] of subject.courses ?? []) courses.push({ kind: 'course',
          label: `${subject.code} ${number}`, extra: `${title} ${subject.name}`, detail: title });
      }
      courseIndex = indexChoices(courses);
      courseKey = key;
    }
    const recovered = recoveredPeople(term.value);
    const allKey = `${key}|${peopleVersion}|${recovered.length}`;
    if (!merged || allKey !== mergedKey) {
      const persons = new Map(peopleIndex);
      for (const person of recovered) {
        persons.set(gradeNameKey(person.name), indexChoices([{ kind: 'person', label: person.name,
          email: person.email, detail: 'OSU surname match this term' }])[0]);
      }
      merged = courseIndex.concat([...persons.values()]);
      mergedKey = allKey;
    }
    return merged;
  }

  function setActive(index) {
    active = index;
    [...options.children].forEach((node, i) => {
      node.classList.toggle('is-active', i === active);
      node.setAttribute('aria-selected', String(i === active));
    });
    if (active >= 0) {
      input.setAttribute('aria-activedescendant', `search-option-${active}`);
      options.children[active]?.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  }

  function choose(choice) {
    input.value = choice.label;
    input.dataset.person = choice.kind === 'person' ? choice.label : '';
    form.requestSubmit();
  }

  function render(preserveSelection = false) {
    const selected = preserveSelection && navigated ? current[active] : null;
    const q = spaceCourseCode(input.value).trim();
    current = q ? searchChoices(q, indexed()) : [
      { kind: 'course', label: 'CSE 2221', detail: 'Software I: Software Components' },
      { kind: 'course', label: 'MATH 1151', detail: 'Calculus I' },
      { kind: 'course', label: 'ENGLISH 1110', detail: 'First-Year English Composition' },
    ];
    options.replaceChildren();
    for (const [i, choice] of current.entries()) {
      const node = document.createElement('div');
      node.id = `search-option-${i}`; node.className = 'search-option'; node.setAttribute('role', 'option');
      const avatar = document.createElement('span');
      avatar.className = choice.kind === 'person' ? 'search-avatar' : 'search-course-icon';
      if (choice.kind === 'person') {
        avatar.textContent = initials(choice.label);
        const url = faceFor(choice.email);
        if (url) {
          const img = document.createElement('img'); img.src = url; img.alt = ''; img.loading = 'lazy';
          img.addEventListener('error', () => img.remove(), { once: true }); avatar.append(img);
        }
      } else avatar.append(icon('book', 19));
      const text = document.createElement('span'); text.className = 'search-option-text';
      const name = document.createElement('strong'); name.textContent = choice.label;
      const detail = document.createElement('small'); detail.textContent = choice.detail;
      text.append(name, detail);
      const kind = document.createElement('span'); kind.className = 'search-kind';
      kind.textContent = choice.kind === 'person' ? 'Professor' : 'Course';
      node.append(avatar, text, kind, icon('arrow', 16));
      node.addEventListener('mousedown', (event) => event.preventDefault());
      node.addEventListener('click', () => choose(choice));
      node.addEventListener('pointermove', () => { navigated = true; setActive(i); });
      options.append(node);
    }
    if (incomplete && !preparing) {
      feedback.textContent = 'Some suggestions are unavailable. You can still search.';
    } else if (!current.length) {
      feedback.textContent = preparing ? 'Loading suggestions…' : 'No close matches. Enter to search the live catalog.';
    } else feedback.textContent = q ? `${current.length} ${current.length === 1 ? 'suggestion' : 'suggestions'}` : 'Try a course, a name, or a subject';
    input.setAttribute('aria-expanded', 'true');
    const previous = selected ? current.findIndex((choice) => choice.kind === selected.kind && choice.label === selected.label) : -1;
    // Enter runs whatever is highlighted, so nothing is unless it is what the
    // student typed or the likely end of a word they have not finished. "CSE"
    // used to open CSE 1110, and "Smith" a professor called Smitha.
    const lead = !q || !current.length ? -1 : current[0].score === 1000 || (!isWholeQuery(q, current) && namesIt(q, current[0])) ? 0 : -1;
    setActive(previous >= 0 ? previous : lead);
  }

  async function enrich(query, version) {
    if (/\d/.test(query) || query.length < 3) return;
    try {
      const asked = term.value;
      const result = await searchAllPages({ q: query, term: asked, maxPages: 2 });
      if (version !== generation || !dialog.open || term.value !== asked) return;
      for (const entry of result.courses) for (const section of entry.sections ?? []) {
        for (const person of instructorsOf(section)) {
          if (searchScore(query, person.name) > 0) remember(person, TEACHING);
        }
      }
      render(true);
    } catch { /* Local suggestions remain usable during an API outage. */ }
  }

  function open() {
    if (dialog.open) return;
    returnFocus = document.activeElement === document.body ? launch : document.activeElement;
    navigated = false;
    if (document.querySelector('.app').dataset.rail === 'open') document.querySelector('#rail-toggle').click();
    dialog.showModal(); input.focus(); input.select(); render(); prepare();
    const version = ++generation;
    clearTimeout(timer); timer = setTimeout(() => enrich(input.value.trim(), version), 280);
  }
  function close() {
    if (!dialog.open || closing) return;
    closing = true; dialog.dataset.closing = 'true';
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setTimeout(() => { dialog.close(); delete dialog.dataset.closing; closing = false; }, reduced ? 0 : 110);
  }
  launch.addEventListener('click', open);
  document.querySelector('#search-close').addEventListener('click', close);
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
  });
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
  dialog.addEventListener('close', () => {
    ++generation; clearTimeout(timer); input.setAttribute('aria-expanded', 'false');
    returnFocus?.focus({ preventScroll: true });
  });
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); dialog.open ? close() : open(); }
  });
  document.addEventListener('pointerdown', (event) => {
    if (document.querySelector('.app').dataset.rail === 'open' && !event.target.closest('#rail, #rail-toggle'))
      document.querySelector('#rail-toggle').click();
  });
  input.addEventListener('input', () => {
    input.dataset.person = ''; navigated = false; render(); const version = ++generation;
    clearTimeout(timer); timer = setTimeout(() => enrich(input.value.trim(), version), 280);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      navigated = true;
      // One stop past the ends is the box itself, so what was typed can be
      // reached again from the list.
      const stops = current.length + 1;
      if (current.length) setActive((active + 1 + (event.key === 'ArrowDown' ? 1 : -1) + stops) % stops - 1);
    } else if (event.key === 'Enter' && active >= 0 && current[active]) {
      event.preventDefault(); choose(current[active]);
    }
  });
  document.querySelector('#go').addEventListener('click', (event) => {
    if (active >= 0 && current[active]) { event.preventDefault(); choose(current[active]); }
  });
  form.addEventListener('submit', () => {
    // The search is about to replace the row or button it was opened from.
    returnFocus = document.querySelector('#results');
    label.textContent = input.value.trim() || 'Search courses & professors'; close();
  });
  term.addEventListener('change', () => { if (dialog.open) render(); });
  const syncLabel = () => { label.textContent = input.value.trim() || 'Search courses & professors'; };
  new MutationObserver(syncLabel).observe(document.querySelector('#results'), { childList: true });
  syncLabel();
  document.querySelector('#filter-close').addEventListener('click', () => {
    if (document.querySelector('.app').dataset.rail === 'open') document.querySelector('#rail-toggle').click();
    document.querySelector('#rail-toggle').focus();
  });
  // Tabbing past the last filter would land on something the panel covers.
  document.querySelector('#rail').addEventListener('focusout', (event) => {
    const next = event.relatedTarget;
    if (!next || document.querySelector('.app').dataset.rail !== 'open') return;
    if (!next.closest('#rail, #rail-toggle')) document.querySelector('#rail-toggle').click();
  });
  document.querySelector('#rail-toggle').addEventListener('click', () => {
    setTimeout(() => {
      if (document.querySelector('.app').dataset.rail === 'open') document.querySelector('#filter-close').focus();
    }, 0);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !dialog.open && document.querySelector('.app').dataset.rail === 'open') document.querySelector('#filter-close').click();
  });
}
