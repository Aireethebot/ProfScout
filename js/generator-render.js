// In plain English: Draws the Plan tab: the course list you add, the time limits and priorities, and the
// ranked schedules the planner comes back with.

import { instructorsOf, sectionTimes } from "./format.js";

const WEIGHTS = [
  ["seats", "Open seats"],
  ["rating", "RateMyProfessors rating"],
  ["lateStart", "Later starts"],
  ["earlyEnd", "Earlier finishes"],
  ["compactGaps", "Shorter gaps"],
];

const MODE_CHOICES = [
  ["inPerson", "In person"],
  ["hybrid", "Hybrid"],
  ["distance", "Online / distance"],
  ["arranged", "Arranged / other"],
];

// Index is the weight the planner uses, 0 to 3.
const PRIORITY_LABELS = ["Not at all", "A little", "Important", "Very"];
const FACTOR_LABELS = new Map(WEIGHTS);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function clock(minutes) {
  if (!Number.isFinite(minutes)) return "—";
  const hour = Math.floor(minutes / 60);
  const shown = hour % 12 || 12;
  return `${shown}:${String(Math.round(minutes) % 60).padStart(2, "0")}${hour < 12 ? "a" : "p"}`;
}

function metric(value, label) {
  const item = el("div", "gen-metric");
  item.append(el("strong", null, value), el("span", null, label));
  return item;
}

function factorBreakdown(result, weights) {
  const available = Object.entries(result.factors ?? {})
    .filter(([key, value]) => Number.isFinite(value) && Number(weights?.[key]) > 0)
    .sort((a, b) => (Number(weights[b[0]]) * b[1]) - (Number(weights[a[0]]) * a[1]))
    .slice(0, 3)
    .map(([key, value]) => `${FACTOR_LABELS.get(key) ?? key}: ${value >= 67 ? "strong" : value >= 34 ? "mixed" : "weak"}`);
  return available.length ? available.join(" · ") : "No ranking priorities selected";
}

function resultCard(result, index, preferences, pins, onUse, onPin) {
  const card = el("article", "gen-result");
  const head = el("header", "gen-result-head");
  const title = el("div");
  title.append(el("p", "eyebrow", index === 0 ? "Top result" : `Option ${index + 1}`));
  title.append(el("h3", "gen-result-title", index === 0 ? "Best fit" : `Alternative ${index + 1}`));
  title.append(el("p", "gen-factors", factorBreakdown(result, preferences.weights)));
  const use = el("button", "gen-use", "Use this schedule");
  use.type = "button";
  use.addEventListener("click", () => onUse(result));
  head.append(title, use);
  card.append(head);

  const metrics = el("div", "gen-metrics");
  const m = result.metrics;
  metrics.append(
    metric(m.minSeats == null ? "—" : String(m.minSeats), "minimum seats"),
    metric(m.rating == null ? "—" : m.rating.toFixed(1), "average rating"),
    metric(`${m.gaps} min`, "weekly gaps"),
    metric(`${clock(m.averageStart)}–${clock(m.averageEnd)}`, "average day"),
  );
  card.append(metrics);

  const list = el("ul", "gen-sections");
  for (const pkg of result.packages) {
    const item = el("li");
    const code = `${pkg.course.subject} ${pkg.course.catalogNumber}`;
    // Every meeting of every section. Showing the first one hid 8 AM labs.
    const numbers = pkg.sections.map((section) => section.classNumber).join(", ");
    const people = [...new Set(pkg.sections.flatMap((section) => instructorsOf(section).map((person) => person.name)))];
    const identity = el("div", "gen-section-name");
    identity.append(el("strong", null, code));
    const pinKey = pkg.desiredKey ?? code;
    const pinned = pins?.[pinKey] === pkg.packageKey;
    const pin = el("button", `gen-pin${pinned ? " is-pinned" : ""}`, pinned ? "Pinned" : "Pin");
    pin.type = "button";
    pin.dataset.pin = pkg.packageKey ?? numbers;
    pin.setAttribute("aria-pressed", String(pinned));
    pin.setAttribute("aria-label", `${pinned ? "Unpin" : "Pin"} ${code} sections ${numbers}`);
    pin.addEventListener("click", () => onPin(pkg));
    identity.append(pin);
    item.append(identity);
    const times = el("div", "gen-times");
    for (const section of pkg.sections) times.append(el("span", null, sectionTimes(section)));
    if (pkg.alsoOffers?.length) {
      times.append(el("span", "gen-also", `${code} also has ${pkg.alsoOffers.join(" and ")} sections. Ohio State's data does not say which go with this one, so check if you need to add one.`));
    }
    if (pkg.leftOut?.length) {
      times.append(el("span", "gen-also", `${code} has other ${pkg.leftOut.join(" and ")} sections that Ohio State's data does not link to a lecture, so they are not offered here.`));
    }
    item.append(times);
    if (people.length) item.append(el("span", null, people.join(" & ")));
    list.append(item);
  }
  card.append(list);
  return card;
}

export function renderGenerator({
  desired, preferences, results = [], phase = "idle", note = "", pins = {},
  onBack, onAdd, onRemove, onSuggest = async () => [], onGenerate, onUse, onPin = () => {},
  onPreferences = () => "", onUnpin = () => {}, draft = "",
}) {
  const wrap = el("section", "generator");
  const head = el("header", "gen-head");
  const heading = el("div");
  heading.append(el("p", "eyebrow", "Automatic schedule generator"));
  heading.append(el("h2", "gen-title", "Build a conflict-free schedule"));
  const back = el("button", "plan-action", "Back to my schedule");
  back.type = "button";
  back.addEventListener("click", onBack);
  head.append(heading, back);
  wrap.append(head);
  wrap.append(el("p", "gen-intro", "Add each course you want. ProfScout keeps linked lectures, labs and recitations together, applies busy times from Filters, then ranks complete schedules using your priorities."));

  const addForm = el("form", "gen-add");
  const label = el("label", "f-label", "Desired course");
  label.setAttribute("for", "gen-course");
  const input = el("input", "f-ctl");
  input.setAttribute("id", "gen-course");
  input.type = "text";
  input.placeholder = "Course number or name";
  input.value = draft;
  input.autocomplete = "off";
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", "gen-suggestions");
  const suggestions = el("ul", "gen-suggestions");
  suggestions.setAttribute("id", "gen-suggestions");
  suggestions.setAttribute("role", "listbox");
  suggestions.setAttribute("aria-label", "Course suggestions");
  suggestions.hidden = true;
  let suggestionRequest = 0;
  const showSuggestions = async () => {
    const request = ++suggestionRequest;
    const choices = await onSuggest(input.value);
    if (request !== suggestionRequest) return;
    suggestions.replaceChildren();
    for (const choice of choices) {
      const item = el("li");
      item.setAttribute("role", "presentation");
      const button = el("button", "gen-suggestion");
      button.setAttribute("role", "option");
      button.type = "button";
      button.append(el("strong", null, choice.code), el("span", null, choice.title));
      button.addEventListener("click", async () => {
        if (await onAdd(choice)) input.value = "";
        suggestions.hidden = true;
      });
      item.append(button);
      suggestions.append(item);
    }
    suggestions.hidden = choices.length === 0;
  };
  const closeSuggestions = () => { suggestionRequest += 1; suggestions.hidden = true; };
  // Pressing a suggestion must not blur the box first: Safari gives a clicked
  // button no focus, so the list would close under the finger.
  suggestions.addEventListener("mousedown", (event) => event.preventDefault());
  addForm.addEventListener("focusout", (event) => { if (!addForm.contains(event.relatedTarget)) closeSuggestions(); });
  addForm.addEventListener("keydown", (event) => {
    if (suggestions.hidden) return;
    if (event.key === "Escape") { event.preventDefault(); input.focus(); closeSuggestions(); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const stops = [input, ...suggestions.querySelectorAll(".gen-suggestion")];
    const at = Math.max(0, stops.indexOf(document.activeElement));
    stops[(at + (event.key === "ArrowDown" ? 1 : -1) + stops.length) % stops.length].focus();
  });
  input.addEventListener("input", showSuggestions);
  input.addEventListener("focus", () => { if (suggestions.hidden && input.value) showSuggestions(); });
  const inputWrap = el("div", "gen-input-wrap");
  inputWrap.append(input, suggestions);
  const add = el("button", "gen-add-button", "Add course");
  add.type = "submit";
  addForm.append(label, inputWrap, add);
  addForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (await onAdd(input.value)) {
      input.value = "";
      suggestions.hidden = true;
    }
  });
  wrap.append(addForm);

  const chips = el("ul", "gen-courses");
  for (const choice of desired) {
    const code = choice.code ?? choice;
    const key = choice.key ?? code;
    const item = el("li");
    const remove = el("button", "gen-course-chip", `${code}${choice.family ? " (any version)" : ""} ×`);
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove ${code}`);
    remove.addEventListener("click", () => onRemove(key));
    item.append(remove);
    if (pins?.[key]) {
      const unpin = el("button", "gen-unpin", "Pinned, press to unpin");
      unpin.type = "button";
      unpin.setAttribute("aria-label", `Unpin ${code}`);
      unpin.addEventListener("click", () => onUnpin(key));
      item.append(unpin);
    }
    chips.append(item);
  }
  wrap.append(chips);

  const form = el("form", "gen-preferences");
  form.append(el("h3", "gen-subtitle", "Your limits"));

  const bounds = el("div", "gen-bounds");
  const earliestLabel = el("label", "f-label", "No class before");
  const earliest = el("input", "f-ctl");
  earliest.type = "time";
  earliest.value = preferences.earliest ?? "";
  earliestLabel.append(earliest);
  const latestLabel = el("label", "f-label", "No class after");
  const latest = el("input", "f-ctl");
  latest.type = "time";
  latest.value = preferences.latest ?? "";
  latestLabel.append(latest);
  const fullLabel = el("label", "gen-check");
  const excludeFull = el("input");
  excludeFull.type = "checkbox";
  excludeFull.checked = preferences.excludeFull !== false;
  fullLabel.append(excludeFull, document.createTextNode("Only open classes"));
  bounds.append(earliestLabel, latestLabel, fullLabel);
  form.append(bounds);
  // Plain text, not an icon in the label: tapping that unticked the box, and a
  // hover title says nothing on a phone.
  form.append(el("p", "gen-mode-note", "Only open classes leaves out any choice where a lecture, lab or recitation you need is full."));

  const modes = el("fieldset", "gen-modes");
  modes.append(el("legend", "f-label", "Instruction modes"));
  const modeControls = new Map();
  for (const [key, text] of MODE_CHOICES) {
    const modeLabel = el("label", "gen-check");
    const checkbox = el("input");
    checkbox.type = "checkbox";
    checkbox.checked = preferences.allowedModes?.includes(key) ?? true;
    modeControls.set(key, checkbox);
    modeLabel.append(checkbox, document.createTextNode(text));
    modes.append(modeLabel);
  }
  modes.append(el("span", "gen-mode-note", "Online / distance includes classes with no set meeting time."));
  form.append(modes);

  const weights = el("fieldset", "gen-weights");
  weights.append(el("legend", "gen-subtitle", "How important is each of these to you?"));
  weights.append(el("p", "gen-weights-note", "Your answers decide which schedules are listed first."));
  const controls = new Map();
  for (const [key, text] of WEIGHTS) {
    // Buttons with every answer in view, not a slider: a slider showed one word
    // at a time, so nobody could tell what the word was measured against.
    const control = el("fieldset", "gen-weight");
    const name = el("legend", "gen-weight-name", text);
    control.append(name);
    const saved = Math.round(Number(preferences.weights?.[key] ?? 1));
    const choices = el("div", "gen-choices");
    const radios = PRIORITY_LABELS.map((word, value) => {
      const choice = el("label", "gen-choice");
      const radio = el("input");
      radio.type = "radio";
      radio.name = `gen-weight-${key}`;
      radio.value = String(value);
      radio.checked = value === saved;
      choice.append(radio, el("span", null, word));
      choices.append(choice);
      return radio;
    });
    controls.set(key, radios);
    control.append(choices);
    if (key === "rating") control.append(el("p", "gen-mode-note", "Counts professors with 5 or more reviews. The rest neither help nor hurt."));
    weights.append(control);
  }
  form.append(weights);

  const generate = el("button", "gen-generate", phase === "loading" ? "Generating…" : "Generate schedules");
  generate.type = "submit";
  generate.disabled = desired.length < 2;
  // Not disabled while it works: that would throw keyboard focus off the page.
  if (phase === "loading") generate.setAttribute("aria-disabled", "true");
  form.append(generate);
  if (desired.length < 2 && phase !== "loading") {
    form.append(el("p", "gen-need", desired.length ? "Add one more course to generate schedules." : "Add at least two courses to generate schedules."));
  }
  const chosen = () => ({
    earliest: earliest.value,
    latest: latest.value,
    excludeFull: excludeFull.checked,
    allowedModes: [...modeControls].filter(([, checkbox]) => checkbox.checked).map(([key]) => key),
    weights: Object.fromEntries([...controls].map(([key, radios]) =>
      [key, Number(radios.find((radio) => radio.checked)?.value ?? 1)])),
  });
  // Adding a course redraws this whole form, so a choice is handed over as it
  // is made. Waiting for Generate threw it away.
  form.addEventListener("change", () => {
    const outdated = onPreferences(chosen());
    if (!outdated) {
      // A note about a limit is out of date once a limit changes. The one that says to press Generate is not.
      const old = wrap.querySelector(".gen-note");
      if (old && !old.dataset.outdated) old.remove();
      return;
    }
    wrap.querySelector(".gen-results")?.remove();
    generate.textContent = "Generate schedules";
    generate.removeAttribute("aria-disabled");
    let status = wrap.querySelector(".gen-note");
    if (!status) form.after(status = el("p", "gen-note"));
    status.className = "gen-note";
    status.setAttribute("role", "status");
    status.dataset.outdated = "true";
    status.textContent = outdated;
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (generate.getAttribute("aria-disabled") === "true") return;
    onGenerate(chosen());
  });
  wrap.append(form);

  if (note) {
    const status = el("p", phase === "error" ? "gen-note is-error" : "gen-note", note);
    status.setAttribute("role", phase === "error" ? "alert" : "status");
    wrap.append(status);
  }

  if (results.length) {
    const list = el("div", "gen-results");
    list.append(el("h3", "gen-subtitle", `${results.length} schedule${results.length === 1 ? "" : "s"}`));
    results.forEach((result, index) => list.append(resultCard(result, index, preferences, pins, onUse, onPin)));
    wrap.append(list);
  }

  return wrap;
}
