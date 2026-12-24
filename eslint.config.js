// The code mistakes check (npm run lint): real mistakes only (a name that does not exist, a repeated key, code that can
// never run), not style.
"use strict";

const js = require("@eslint/js");
const globals = require("globals");

// Style or habit rules of the recommended set: they flag working code, so they are off.
const OFF = ["no-unused-vars", "no-useless-escape", "no-useless-assignment", "no-empty", "no-misleading-character-class", "no-irregular-whitespace", "no-control-regex", "no-useless-catch"];
const rules = { ...js.configs.recommended.rules, ...Object.fromEntries(OFF.map((name) => [name, "off"])), "no-constant-condition": ["error", { checkLoops: false }] };
// Scripts one browser file defines and another uses.
const SHARED = ["ZipRead", "ChatParse", "ChatMatch", "ChatFingerprint", "XlsxRead", "protomapsL", "htmx", "L", "__ASSETS__"];

module.exports = [
  { ignores: ["node_modules/**", "tests/**", "data/**", "docs/**", "landing-sample/**", "scripts/**/*.test.js"] },
  // Scripts that drive a browser hand functions to it.
  { files: ["scripts/**/*.js"], languageOptions: { globals: { ...globals.browser } } },
  {
    files: ["**/*.js"],
    languageOptions: { ecmaVersion: "latest", sourceType: "commonjs", globals: { ...globals.node } },
    linterOptions: { reportUnusedDisableDirectives: "off" },
    rules
  },
  // Read by the server and the browser alike.
  { files: ["domain/chat*.js"], languageOptions: { globals: { self: "readonly" } } },
  {
    files: ["web/static/**/*.js"],
    languageOptions: { globals: { ...globals.browser, ...globals.serviceworker, ...Object.fromEntries(SHARED.map((name) => [name, "readonly"])) } }
  },
  // Parts of one script (web/appScript.js) use each other's names; the joined script is checked by tests/web/app-script.test.js.
  { files: ["web/static/app/*.js"], rules: { "no-undef": "off" } }
];
