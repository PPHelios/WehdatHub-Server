const assert = require("node:assert/strict");
const fs = require("node:fs");
const cwd = process.cwd();
const { chromium } = require(cwd + "/node_modules/playwright");
const sharp = require(cwd + "/node_modules/sharp");
const { visual, VISUAL_SLUGS } = require(cwd + "/web/landing/visuals");
const { cssTokens } = require(cwd + "/domain/brand");
const out = "web/static/landing/guides";
const css = fs.readFileSync("web/static/landing/visuals.css", "utf8");
const fontFaces = [["arabic", "U+0600-06FF,U+0750-077F,U+08A0-08FF,U+FB50-FDFF,U+FE70-FEFF"], ["latin", "U+0000-05FF,U+2000-22FF"]].map(([set, range]) => `@font-face{font-family:Readex; font-weight:160 700; unicode-range:${range}; src:url(data:font/woff2;base64,${fs.readFileSync(`web/static/fonts/readex-${set}.woff2`).toString("base64")})}`).join("");
const photo = "data:image/webp;base64," + fs.readFileSync("web/static/landing/interior.webp").toString("base64");
const build = (slug, lang, theme, shot) => `<!doctype html><html data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>${cssTokens()}${fontFaces}${css} *{box-sizing:border-box}body{margin:0;font-family:Readex,system-ui}.gv{border:0; padding:12px} ${shot ? "html{font-size:22px}.gv{min-block-size:630px;border-radius:0;padding:24px 68px}" : ""}</style></head><body>${visual(slug,lang === "en").replace("/app/static/landing/interior.webp",photo)}</body></html>`;
(async () => {
  assert.equal(VISUAL_SLUGS.length,20);
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  try {
    const shot = await browser.newPage({viewport:{width:1200,height:630}});
    const mobile = await browser.newPage({viewport:{width:320,height:800}});
    for (const slug of VISUAL_SLUGS) for (const lang of ["ar","en"]) {
      await shot.setContent(build(slug,lang,"light",true));
      await shot.evaluate(() => document.fonts.ready);
      const visual = shot.locator(".gv");
      const box = await visual.boundingBox();
      assert.equal(box.height, 630, slug + " " + lang + " screenshot height");
      assert.equal(box.width, 1200);
      assert.equal(await shot.locator("svg").evaluateAll(svgs => svgs.every(s => s.childElementCount > 0)), true, slug + " icon");
      await sharp(await visual.screenshot()).webp({quality:86}).toFile(`${out}/${slug}-${lang}.webp`);
      await mobile.setContent(build(slug,lang,"dark",false));
      assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), 320, slug + " " + lang + " mobile overflow");
    }
  } finally {
    await browser.close();
  }
  console.log("Verified 40 WebP crops at 1200×630 and 40 narrow dark-theme previews");
})().catch(e => { console.error(e); process.exitCode = 1; });
