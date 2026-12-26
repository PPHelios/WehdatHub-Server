// lib/schedulePdfWorker.js — Worker thread entry: renders schedule/offer PDFs (satori + sharp) off the main event loop
"use strict";

const { parentPort } = require("worker_threads");
const sharp = require("sharp");
const { renderSchedulePdfInProcess } = require("./schedulePdf");

sharp.concurrency(2);
sharp.cache(false);

parentPort.on("message", async ({ id, data }) => {
  try {
    const buf = await renderSchedulePdfInProcess(data);
    parentPort.postMessage({ id, ok: true, data: buf, rss: process.memoryUsage().rss });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: err.message, code: err.code });
  }
});
