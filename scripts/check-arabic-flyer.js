// Run locally for images, or on the staging app host with FLYER_SEARCH_URL and FLYER_SEARCH_TOKEN.
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { readFileSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: pause } = require("node:timers/promises");
const { chromium } = require("playwright");
const Flyer = require("../lib/flyer");
const { SAMPLES, sampleInputs } = require("../tests/flyer/samples");

const dataUrl = (type, buffer) => `data:${type};base64,${buffer.toString("base64")}`;
const p95 = (times) => [...times].sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1];
const cgroupMemory = "/sys/fs/cgroup/memory.current";

async function measure(url, token, work) {
  const times = [];
  const failures = {};
  const started = performance.now();
  let peakBytes = null;
  let done = false;
  const sampleMemory = () => {
    try {
      peakBytes = Math.max(peakBytes || 0, Number(readFileSync(cgroupMemory, "utf8")));
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
  };
  const timer = setInterval(sampleMemory, 200);
  const searches = (async () => {
    // One paced search stream using a staging broker. Count rate limits separately.
    do {
      const start = performance.now();
      try {
        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(5000),
          redirect: "error"
        });
        const body = await res.json();
        if (res.ok && Array.isArray(body.items)) times.push(performance.now() - start);
        else {
          const key = res.ok ? "unexpectedSearchResponse" : res.status;
          failures[key] = (failures[key] || 0) + 1;
        }
      } catch {
        failures.requestError = (failures.requestError || 0) + 1;
      }
      if (!done) await pause(Math.max(0, 1000 - (performance.now() - start)));
    } while (!done);
  })();
  try {
    await work();
  } finally {
    done = true;
    clearInterval(timer);
    await searches;
  }
  return { durationMs: Math.round(performance.now() - started), searches: times.length,
    searchP95Ms: times.length ? Math.round(p95(times)) : null, failures, peakCgroupMiB: peakBytes === null ? null : Math.round(peakBytes / 1048576) };
}

async function main() {
  const url = process.env.FLYER_SEARCH_URL;
  const token = process.env.FLYER_SEARCH_TOKEN;
  assert.equal(Boolean(url), Boolean(token), "Set both staging search environment variables or neither");
  if (url) assert.match(new URL(url).pathname, /\/api\/v1\/search$/, "Use the staging mobile search endpoint");

  const out = process.argv[2] || await fs.mkdtemp(path.join(os.tmpdir(), "wehdathub-flyer-"));
  await fs.mkdir(out, { recursive: true });
  const sample = SAMPLES.find(({ name }) => name === "08-long-arabic-name-many-features");
  const { bufs, logoBuf, agency, broker } = await sampleInputs(sample);
  const listing = { ...sample.listing, code: "A-12", price_value: 12500000 };
  const model = Flyer.buildFlyerModel({ listing, agency, broker });
  const baseline = await Flyer.renderFlyerImage({ model, bufs, logoBuf,
    primary: agency.primary_color, secondary: agency.secondary_color, format: "png" });
  await fs.writeFile(path.join(out, "satori-current.png"), baseline);

  const font = await Flyer.loadFont("Cairo-Regular.ttf");
  // Prototype uses only the synthetic fixture and fixed labels. Production HTML needs escaped listing data.
  const html = `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8">
    <style>
      @font-face{font-family:Cairo;src:url(${dataUrl("font/ttf", font)})}
      body{margin:0;background:#111a2c;color:white;font:32px Cairo}
      article{width:1080px;box-sizing:border-box;padding:40px}
      header{display:flex;align-items:center;gap:20px}
      header img{width:180px}
      h1{font-size:54px;line-height:1.35}
      .photos{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
      .photos img{width:100%;height:190px;object-fit:cover;border-radius:14px}
      .photos img:first-child{grid-column:1/-1;height:490px}
    </style>
    <article><header><img src="${dataUrl("image/png", logoBuf)}">نايل هومز</header>
    <h1>${listing.compound}</h1>
    <div class="photos">${bufs.map((buf) => `<img src="${dataUrl("image/jpeg", buf)}">`).join("")}</div>
    <p>كود الوحدة <bdi dir="ltr">${listing.code}</bdi> · السعر <bdi dir="ltr">${listing.price_value.toLocaleString("en-US")}</bdi> ج.م.</p>
    <p>للتواصل <bdi dir="ltr">+20 100 000 0001</bdi></p></article>`;

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1080, height: 1600 } });
    const render = async () => {
      await page.setContent(html, { timeout: 10000 });
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(Array.from(document.images, (img) => img.decode()));
      });
      const checks = await page.locator("article").evaluate((article) => ({
        direction: getComputedStyle(article).direction,
        fontLoaded: [...document.fonts].some((fontFace) => fontFace.status === "loaded"),
        fits: article.scrollWidth === article.clientWidth,
        images: article.querySelectorAll("img").length,
        isolated: [...article.querySelectorAll("bdi")].map((node) => node.textContent)
      }));
      assert.deepEqual(checks, { direction: "rtl", fontLoaded: true, fits: true, images: bufs.length + 1,
        isolated: ["A-12", "12,500,000", "+20 100 000 0001"] });
      return page.locator("article").screenshot({ timeout: 10000 });
    };
    await fs.writeFile(path.join(out, "chromium-arabic.png"), await render());
    const jobs = [];
    const burst = async () => {
      const enqueued = performance.now();
      for (let i = 0; i < 6; i++) {
        const start = performance.now();
        await render();
        jobs.push({ queueMs: Math.round(start - enqueued), renderMs: Math.round(performance.now() - start) });
      }
    };
    const searchBaseline = url ? await measure(url, token, () => pause(20000)) : null;
    if (url && (!searchBaseline.searches || Object.keys(searchBaseline.failures).length)) {
      console.error("Staging search baseline failed", searchBaseline);
      process.exitCode = 1;
      return;
    }
    let underLoad = null;
    if (url) {
      underLoad = await measure(url, token, async () => {
        const deadline = performance.now() + 20000;
        do {
          await burst();
        } while (performance.now() < deadline);
      });
    } else {
      await burst();
    }
    const report = { jobs, searchBaseline, underLoad };
    await fs.writeFile(path.join(out, "results.json"), JSON.stringify(report, null, 2));
    console.log(out, report);
    if (underLoad && (!underLoad.searches || Object.keys(underLoad.failures).length))
      process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
