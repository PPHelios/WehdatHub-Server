// lib/util.js — Concurrency Limiters, Rate Gates, Serializers & Helper Utilities
"use strict";

const crypto = require("crypto");

const Phone = require("../domain/phone");

/**
 * Promise-based non-blocking sleep timer.
 */
const sleep = (ms) =>
  new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));

/**
 * Normalizes phone numbers to international digits through domain/phone.js (the one rule, P1).
 * Keeps the old contract for callers: "" for empty input, and plain digits when the input is not a
 * recognizable phone (WhatsApp ids are always international, so they pass through unchanged).
 */
const normalizePhone = (p) =>
  p ? Phone.normalizePhone(p) || toAsciiDigitsOnly(p) : "";
const toAsciiDigitsOnly = (p) => Phone.toAsciiDigits(String(p).replace(/@.*$/, "")).replace(/\D/g, "");

/**
 * Generates standard hex-encoded SHA-1 hash.
 */
const sha1 = (s) =>
  crypto
    .createHash("sha1")
    .update(String(s || ""))
    .digest("hex");

/**
 * Enforces a strict execution timeout on any asynchronous Promise.
 */
function withTimeout(promise, ms, label = "operation") {
  let t;
  return Promise.race([
    promise,
    new Promise((_, rej) => {
      t = setTimeout(() => {
        const err = new Error(`${label} timeout`);
        err.code = "TIMEOUT";
        rej(err);
      }, ms);
    })
  ]).finally(() => clearTimeout(t));
}

/**
 * Concurrency limiter with a bounded FIFO queue to apply back-pressure.
 */
function createLimiter(concurrency, { maxQueue = Infinity } = {}) {
  let active = 0;
  const queue = [];

  const next = () => {
    active--;
    const job = queue.shift();
    if (job) job();
  };

  const limiter = (fn) =>
    new Promise((resolve, reject) => {
      const run = () => {
        active++;
        Promise.resolve().then(fn).then(resolve, reject).finally(next);
      };

      if (active < concurrency) {
        run();
      } else if (queue.length >= maxQueue) {
        const err = new Error("QUEUE_FULL");
        err.code = "QUEUE_FULL";
        reject(err);
      } else {
        queue.push(run);
      }
    });

  limiter.stats = () => ({ active, queued: queue.length });
  return limiter;
}

/**
 * Sliding-window gatekeeper: ensures at most `perMinute` calls execute per rolling 60 seconds.
 */
function createRateGate(perMinute) {
  const stamps = [];
  let chain = Promise.resolve();

  return () =>
    (chain = chain.then(async () => {
      for (;;) {
        const now = Date.now();
        while (stamps.length && now - stamps[0] > 60000) {
          stamps.shift();
        }

        if (stamps.length < perMinute) {
          stamps.push(now);
          return;
        }

        await sleep(stamps[0] + 60000 - now + 25);
      }
    }));
}

/**
 * Validates whether an incoming binary buffer matches PKZip magic bytes (50 4B 03 04).
 * Used to verify .xlsx workbooks before feeding them to decompression engines.
 */
function isValidZipBuffer(buf) {
  if (!buf || !Buffer.isBuffer(buf) || buf.length < 4) return false;
  return (
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07) &&
    (buf[3] === 0x04 || buf[3] === 0x06 || buf[3] === 0x08)
  );
}

/** The body of a fetch answer, read in pieces and dropped as soon as it passes `max` bytes (null). The stated length is not trusted. */
async function readCapped(res, max) {
  if (Number(res.headers?.get?.("content-length")) > max) {
    await res.body?.cancel?.().catch(() => {});
    return null;
  }
  if (!res.body) {
    const whole = Buffer.from(await res.arrayBuffer());
    return whole.length <= max ? whole : null;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > max) return null; // leaving the loop cancels the download
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

module.exports = {
  sleep,
  normalizePhone,
  sha1,
  withTimeout,
  createLimiter,
  createRateGate,
  isValidZipBuffer,
  readCapped
};
