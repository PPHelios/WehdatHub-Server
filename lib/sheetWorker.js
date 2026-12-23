// lib/sheetWorker.js — Worker thread entry: reads one uploaded workbook off the main event loop, then ends
"use strict";

const { parentPort, workerData } = require("worker_threads");
const Sheets = require("./sheets");

Sheets.parseHere[workerData.what](Buffer.from(workerData.buffer))
  .then((data) => parentPort.postMessage({ ok: true, data }))
  .catch((err) => parentPort.postMessage({ ok: false, code: err.code, error: err.message }));
