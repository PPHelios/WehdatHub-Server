"use strict";

// Run each setting in a fresh process on the target host: node scripts/benchmark-media.js 1 (or 2).
// Four concurrent photo pipelines and one flyer at a time, using synthetic images and no storage.
const assert = require("node:assert/strict");
const sharp = require("sharp");
const Images = require("../lib/images");
const Flyer = require("../lib/flyer");
const { SAMPLES, sampleInputs } = require("../tests/flyer/samples");

async function main() {
  const threads = Number(process.argv[2] || 2);
  assert.ok([1, 2].includes(threads), "Set Sharp concurrency to 1 or 2");
  sharp.concurrency(threads);
  const sample = SAMPLES.find((entry) => entry.name.startsWith("01"));
  const { bufs, logoBuf, agency, broker } = await sampleInputs(sample);
  const theme = sample.theme || "dark";
  const payload = { model: Flyer.buildFlyerModel({ listing: sample.listing, agency, broker, theme }), theme, bufs, logoBuf };
  const photo = await sharp(bufs[0]).resize(3000, 2000).jpeg().toBuffer();
  const baselineMiB = process.memoryUsage().rss / 1048576;
  const photoMs = [];
  const flyerMs = [];
  async function round() {
    const flyerStart = performance.now();
    await Promise.all([
      Flyer.renderFlyerImage(payload).then((buffer) => {
        assert.ok(buffer.length > 0);
        flyerMs.push(performance.now() - flyerStart);
      }),
      ...Array.from({ length: 4 }, async () => {
        const start = performance.now();
        const full = await Images.normalizeImageBuffer(photo);
        const thumb = await Images.makeThumbBuffer(full);
        assert.ok(full.length > 0 && thumb.length > 0);
        photoMs.push(performance.now() - start);
      })
    ]);
  }
  await round();
  photoMs.length = 0;
  flyerMs.length = 0;
  for (let n = 0; n < 20; n++) await round();
  const p95 = (times) => Math.round(times.sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1]);
  console.log(JSON.stringify({
    threads, photoJobs: photoMs.length, flyers: flyerMs.length, photoP95Ms: p95(photoMs), flyerP95Ms: p95(flyerMs),
    baselineMiB: Math.round(baselineMiB), peakMiB: Math.round(process.resourceUsage().maxRSS / 1024)
  }));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
