import js from "@eslint/js";
import globals from "globals";

export default [
  { ignores: ["data/"] },
  js.configs.recommended,
  { files: ["js/**/*.js"], languageOptions: { globals: globals.browser } },
  { files: ["scripts/**/*.mjs", "mcp/**/*.mjs"], languageOptions: { globals: globals.node } },
  // The tests put a small fake document on the global object. See tests/dom.js.
  { files: ["tests/**/*.{js,mjs}"], languageOptions: { globals: { ...globals.node, document: "readonly" } } },
  { files: ["analytics/**/*.js"], languageOptions: { globals: globals.worker } },
];
