// Every colour and font size on the website comes from domain/designTokens.js (as CSS variables); pages carry no inline styles.
"use strict";
const fs = require("fs");
const path = require("path");

const WEB = path.join(__dirname, "..", "..", "web");
const SHEETS = ["static/app.css", "static/ui.css"].map((f) => path.join(WEB, f));
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const lines = (file, re) => strip(fs.readFileSync(file, "utf8")).split("\n").map((l, i) => [i + 1, l]).filter(([, l]) => re.test(l)).map(([n, l]) => `${path.basename(file)}:${n}: ${l.trim().slice(0, 120)}`);

describe("design tokens only", () => {
  test("stylesheets carry no colour values of their own", () => {
    const bad = SHEETS.flatMap((f) => lines(f, /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/));
    expect(bad).toEqual([]);
  });

  test("every font size is a type token", () => {
    const bad = SHEETS.flatMap((f) => lines(f, /font-size:(?!\s*(?:var\(--|inherit|max\(var\(--))/));
    const shorthand = SHEETS.flatMap((f) => lines(f, /\bfont:(?!\s*inherit)/));
    expect([...bad, ...shorthand]).toEqual([]);
  });

  test("page templates have no style attributes", () => {
    const files = ["views", "routes"].flatMap((d) => fs.readdirSync(path.join(WEB, d)).filter((f) => f.endsWith(".js")).map((f) => path.join(WEB, d, f)));
    const bad = files.flatMap((f) => lines(f, /\sstyle="|font-size:/).filter((l) => !/style-src|^\S+:\d+: \/\/|style="--cr-to:/.test(l)));
    expect(bad).toEqual([]);
  });
});
