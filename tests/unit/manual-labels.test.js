"use strict";
// Every «name» the user guide quotes must still be a name on screen, so a renamed button cannot go stale silently.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "../..");
// Shown only by the phone app (its words live in the app repo), or filled in with a name at run time.
const APP_ONLY = new Set([
  "سلّمه لـ …", "مدّ العقد", "وقّف متابعة العقد", "عدد شهور التمديد", "تأكيد التمديد", "العقد اتغيّر. حدّث القائمة وافتحه تاني.",
  "اختار مدة تخلي إجمالي العقد ١٢٠ شهر أو أقل.", "الرقم مش متاح ليك أو مش متسجل.", "اعرض النتايج"
]);

const files = (dir) => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));

test("the guide only quotes names that are still on screen", () => {
  const source = ["web", "domain", "services", "lib"].flatMap((d) => files(path.join(root, d)))
    .filter((f) => f.endsWith(".js")).map((f) => fs.readFileSync(f, "utf8")).join("\n");
  const stale = files(path.join(root, "docs/manual")).filter((f) => f.endsWith(".md") && !f.endsWith("README.md"))
    .flatMap((f) => [...fs.readFileSync(f, "utf8").matchAll(/«([^»\n]+)»/g)]
      .filter((m) => !source.includes(m[1]) && !APP_ONLY.has(m[1])).map((m) => `${path.basename(f)}: ${m[1]}`));
  assert.deepStrictEqual(stale, []);
});
