// tests/unit/zip-limit.test.js — lib/zipLimit.js: the real unpacked size of a workbook, with a hard stop.
"use strict";

const zlib = require("node:zlib");
const { unpackedSize } = require("../../lib/zipLimit");

/** A small zip: [{ name, data, method = 8, claimed }] (claimed: the unpacked size written in the file). */
function zip(files) {
  const locals = [];
  const central = [];
  let at = 0;
  for (const { name, data, method = 8, claimed = data.length } of files) {
    const packed = method === 8 ? zlib.deflateRawSync(data) : data;
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt16LE(method, 8);
    l.writeUInt32LE(packed.length, 18);
    l.writeUInt32LE(claimed, 22);
    l.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(method, 10);
    c.writeUInt32LE(packed.length, 20);
    c.writeUInt32LE(claimed, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(at, 42);
    locals.push(l, Buffer.from(name), packed);
    central.push(c, Buffer.from(name));
    at += 30 + name.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(files.length, 8);
  e.writeUInt16LE(files.length, 10);
  e.writeUInt32LE(dir.length, 12);
  e.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, dir, e]);
}

const MB = 1024 * 1024;

test("counts what every entry unpacks to, packed or stored", async () => {
  const buf = zip([{ name: "a.xml", data: Buffer.alloc(3000, 65) }, { name: "b.bin", data: Buffer.alloc(500, 1), method: 0 }, { name: "empty", data: Buffer.alloc(0) }]);
  expect(await unpackedSize(buf, MB)).toBe(3500);
  expect(await unpackedSize(buf, 3500)).toBe(3500);
});

test("stops above the limit, alone or in total, whatever size the file claims", async () => {
  await expect(unpackedSize(zip([{ name: "a", data: Buffer.alloc(8 * MB), claimed: 10 }]), 4 * MB)).rejects.toMatchObject({ code: "TOO_LARGE" });
  const many = Array.from({ length: 5 }, (_, i) => ({ name: `s${i}`, data: Buffer.alloc(MB) }));
  await expect(unpackedSize(zip(many), 4 * MB)).rejects.toMatchObject({ code: "TOO_LARGE" });
  expect(await unpackedSize(zip(many), 5 * MB)).toBe(5 * MB);
});

test("a broken or shifted zip is refused", async () => {
  const good = zip([{ name: "a", data: Buffer.alloc(100) }]);
  for (const buf of [Buffer.from("PK\x03\x04 nothing here"), good.subarray(0, good.length - 30), Buffer.concat([Buffer.alloc(10), good])]) {
    await expect(unpackedSize(buf, MB)).rejects.toMatchObject({ code: "BAD_ZIP" });
  }
});
