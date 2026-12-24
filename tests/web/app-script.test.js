// The browser script's parts (web/static/app/) must join into one script with no unknown names (web/appScript.js).
"use strict";

const fs = require("fs");
const { Linter } = require("eslint");
const config = require("../../eslint.config");
const { appScript, SHARED, DIR } = require("../../web/appScript");

test("every part is in the served script, and the joined script has no unknown names", () => {
  expect(fs.readdirSync(DIR).sort()).toEqual([...SHARED, "extras"].map((n) => `${n}.js`).sort());
  const browser = config.filter((c) => (c.files || []).includes("web/static/**/*.js"));
  const found = new Linter().verify(appScript(), [...config.filter((c) => (c.files || []).includes("**/*.js")), ...browser], { filename: "web/static/app.js" });
  expect(found.map((m) => `${m.line} ${m.message}`)).toEqual([]);
});
