// lib/excelWorker.js — Worker thread entry: builds one inventory workbook off the main event loop, then ends
"use strict";

const { parentPort, workerData } = require("worker_threads");
const { buildAgencyInventoryWorkbook } = require("./excel");

buildAgencyInventoryWorkbook(workerData)
  .then((buf) => parentPort.postMessage({ ok: true, data: buf }))
  .catch((err) => parentPort.postMessage({ ok: false, error: err.message }));
