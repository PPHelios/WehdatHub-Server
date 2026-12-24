// lib/dailyAt.js — Jobs that run once a day at a Cairo hour, catching up once if the server was down at that time.
"use strict";

const { toCairoLocal } = require("../domain/leadStages");

/** The Cairo day (YYYY-MM-DD) a job is now due for, or null: before the hour, or already done for that day. */
function dueDay(now, watermark, hour) {
  const [day, time] = toCairoLocal(now).split("T");
  return Number(time.slice(0, 2)) >= hour && watermark?.day !== day ? day : null;
}

module.exports = { dueDay };
