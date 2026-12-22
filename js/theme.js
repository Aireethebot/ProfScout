// In plain English: The light/dark/auto theme switch, remembered in this browser.
//
// Light, dark, or follow the system. The choice lives in localStorage and on
// <html data-theme>; an inline script in <head> applies it before first paint.

const KEY = "profscout.theme";
const ORDER = ["auto", "light", "dark"];
const LABEL = { auto: "Auto", light: "Light", dark: "Dark" };
const ICONS = {
  auto: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor"/></svg>',
  light: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  dark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
};

export function savedTheme(storage) {
  try {
    // Inside the try: a browser that blocks storage throws on the property itself.
    const value = (storage ?? globalThis.localStorage)?.getItem(KEY);
    return ORDER.includes(value) ? value : "auto";
  } catch {
    return "auto";
  }
}

export function applyTheme(mode, root = document.documentElement) {
  if (mode === "light" || mode === "dark") root.dataset.theme = mode;
  else delete root.dataset.theme;
}

export function mountThemeToggle(before) {
  if (typeof before?.parentNode?.insertBefore !== "function" || typeof document?.createElement !== "function") return null;
  let mode = savedTheme();
  const button = document.createElement("button");
  button.type = "button";
  button.className = "theme-toggle";
  const paint = () => {
    button.innerHTML = `${ICONS[mode]}<span class="theme-label">${LABEL[mode]}</span>`;
    button.setAttribute("aria-label", `Theme: ${LABEL[mode]}. Switch theme`);
    button.title = `Theme: ${LABEL[mode]}`;
  };
  button.addEventListener("click", () => {
    mode = ORDER[(ORDER.indexOf(mode) + 1) % ORDER.length];
    try { localStorage.setItem(KEY, mode); } catch { /* private mode */ }
    applyTheme(mode);
    paint();
  });
  paint();
  before.parentNode.insertBefore(button, before);
  return button;
}
