// lib/zipLimit.js — How much a zip (.xlsx) really unpacks to, measured before a spreadsheet library loads it whole. Each entry is
// inflated with a hard stop and dropped, one at a time; the sizes written in the file are not trusted.
"use strict";

const zlib = require("node:zlib");
const { promisify } = require("node:util");

const inflateRaw = promisify(zlib.inflateRaw);
const MAX_ENTRIES = 5000;
const U16 = 0xffff;
const U32 = 0xffffffff;
const EOCD = Buffer.from([0x50, 0x4b, 5, 6]);
const LOCATOR64 = Buffer.from([0x50, 0x4b, 6, 7]);

const bad = () => Object.assign(new Error("Not a readable zip"), { code: "BAD_ZIP" });
const tooBig = () => Object.assign(new Error("The zip unpacks to too much data"), { code: "TOO_LARGE" });
const u64 = (buf, at) => Number(buf.readBigUInt64LE(at));

/** Where the central directory starts; it must end exactly where the end record begins. */
function directoryStart(buf) {
  const end = buf.lastIndexOf(EOCD);
  if (end < 0) throw bad();
  let size = buf.readUInt32LE(end + 12);
  let start = buf.readUInt32LE(end + 16);
  let stop = end;
  if (size === U32 || start === U32 || [4, 6, 8, 10].some((o) => buf.readUInt16LE(end + o) === U16)) {
    const locator = buf.lastIndexOf(LOCATOR64);
    if (locator < 0) throw bad();
    stop = u64(buf, locator + 8);
    if (buf.readUInt32LE(stop) !== 0x06064b50) throw bad();
    size = u64(buf, stop + 40);
    start = u64(buf, stop + 48);
  }
  if (start + size !== stop) throw bad();
  return start;
}

/** The entries of the central directory: [{ method, packed, at }] (at: the local header). */
function entriesOf(buf) {
  const out = [];
  let p = directoryStart(buf);
  while (p + 4 <= buf.length && buf.readUInt32LE(p) === 0x02014b50) {
    if (out.length >= MAX_ENTRIES) throw tooBig();
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    let packed = buf.readUInt32LE(p + 20);
    let at = buf.readUInt32LE(p + 42);
    if (packed === U32 || at === U32) {
      // Zip64: the 8-byte values follow in the extra field, only for the fields marked, in this order.
      let e = p + 46 + nameLen;
      const stop = e + extraLen;
      while (e + 4 <= stop && buf.readUInt16LE(e) !== 1) e += 4 + buf.readUInt16LE(e + 2);
      if (e + 4 > stop) throw bad();
      e += 4;
      if (buf.readUInt32LE(p + 24) === U32) e += 8;
      if (packed === U32) {
        packed = u64(buf, e);
        e += 8;
      }
      if (at === U32) at = u64(buf, e);
    }
    out.push({ method: buf.readUInt16LE(p + 10), packed, at });
    p += 46 + nameLen + extraLen + buf.readUInt16LE(p + 32);
  }
  return out;
}

/**
 * The unpacked size of the whole zip in bytes.
 * @throws {Error} code TOO_LARGE above `max`, BAD_ZIP when it can't be read
 */
async function unpackedSize(buf, max) {
  let total = 0;
  try {
    for (const { method, packed, at } of entriesOf(buf)) {
      const from = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
      if (from + packed > buf.length || (method !== 0 && method !== 8)) throw bad();
      total += method === 0 ? packed : (await inflateRaw(buf.subarray(from, from + packed), { maxOutputLength: Math.max(1, max - total + 1) })).length;
      if (total > max) throw tooBig();
    }
  } catch (err) {
    if (err.code === "TOO_LARGE" || err.code === "ERR_BUFFER_TOO_LARGE") throw tooBig();
    throw bad();
  }
  return total;
}

module.exports = { unpackedSize };
