// tests/web/static-scripts.test.js — Every script a page names under /app/static/ is really served (web/assets.js lists it).
"use strict";

const fs = require("fs");
const path = require("path");
const { loadAssets } = require("../../web/assets");

const WEB = path.join(__dirname, "..", "..", "web");

function sources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "static" ? [] : sources(p);
    return e.name.endsWith(".js") ? [p] : [];
  });
}

test("every script named by a page is served", () => {
  const { files } = loadAssets();
  const named = new Set();
  for (const file of sources(WEB)) {
    const src = fs.readFileSync(file, "utf8");
    for (const m of src.matchAll(/\bassets(?:\.url)?\(\s*"([\w./-]+\.js)"\s*\)/g)) named.add(m[1]);
    for (const m of src.matchAll(/src="\/app\/static\/([\w./-]+\.js)/g)) named.add(m[1]);
  }
  expect(named.has("calculator.js")).toBe(true);
  expect([...named].filter((name) => !files[name])).toEqual([]);
});
