// web/appScript.js — The website's browser script, /app/static/app.js, is written as parts in web/static/app/ and
// served joined in this order. All parts but the last share one function scope, so they see each other's names.
"use strict";

const fs = require("fs");
const path = require("path");

const DIR = path.join(__dirname, "static", "app");
const SHARED = ["core", "signin", "share", "pages", "telegram", "forms", "unitForm", "settings", "search", "places"];
const part = (name) => fs.readFileSync(path.join(DIR, `${name}.js`), "utf8");

function appScript() {
  return `// Wehdat Hub web app client: CSRF header for htmx, offline banner, service worker (scope /app/).\n(function () {\n  "use strict";\n${SHARED.map(part).join("")}})();\n${part("extras")}`;
}

module.exports = { appScript, SHARED, DIR };
