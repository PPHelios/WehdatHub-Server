// tests/unit/uploads-parallel.test.js — Uploads in parallel (patch 5): only a few run at once, the rest are told to retry, slots are freed.
"use strict";

const express = require("express");
const request = require("supertest");
const { uploads, PHOTO } = require("../../web/uploads");

function app(hold) {
  const a = express();
  a.use(express.urlencoded({ extended: false }));
  a.post("/up", uploads([PHOTO]), (req, res) => hold.then(() => res.send("ok")));
  a.post("/ai", uploads([PHOTO], { pool: "ai" }), (req, res) => hold.then(() => res.send("ok")));
  a.post("/save", uploads([PHOTO]), (req, res) => res.send("ok"));
  return a;
}

const BIG = Buffer.alloc(300 * 1024); // over the 256 KB that small requests may skip the slots with
const N = 5; // the default (UPLOADS_IN_PARALLEL unset)

test("with every slot (5) running the next is refused with 503, and a slot frees when one finishes", async () => {
  let release;
  const hold = new Promise((r) => (release = r));
  const srv = app(hold).listen(0);
  try {
    const url = `http://127.0.0.1:${srv.address().port}`;
    const send = () => request(url).post("/up").attach("photos", BIG, { filename: "a.jpg", contentType: "image/jpeg" }).then((r) => r.status);
    const running = Array.from({ length: N }, send);
    await new Promise((r) => setTimeout(r, 400));
    expect(await send()).toBe(503);
    release();
    expect(await Promise.all(running)).toEqual(Array(N).fill(200));
    expect(await send()).toBe(200);
  } finally {
    srv.close();
  }
});

test("uploads waiting on the AI never block saves; a form with no file never waits for a slot", async () => {
  let release;
  const hold = new Promise((r) => (release = r));
  const srv = app(hold).listen(0);
  try {
    const url = `http://127.0.0.1:${srv.address().port}`;
    const file = (path) => request(url).post(path).attach("photos", BIG, { filename: "a.jpg", contentType: "image/jpeg" }).then((r) => r.status);
    const reading = Array.from({ length: N }, () => file("/ai"));
    await new Promise((r) => setTimeout(r, 400));
    expect(await file("/ai")).toBe(503); // the AI slots are full
    expect(await file("/save")).toBe(200); // a save with a photo still has its own slots
    const busy = Array.from({ length: N }, () => file("/up"));
    await new Promise((r) => setTimeout(r, 400));
    expect(await file("/save")).toBe(503); // every file slot is held
    expect(await request(url).post("/save").field("code", "A-1").then((r) => r.status)).toBe(200); // multipart, no file
    expect(await request(url).post("/save").type("form").send({ code: "A-1" }).then((r) => r.status)).toBe(200); // plain form
    release();
    expect(await Promise.all([...reading, ...busy])).toEqual(Array(2 * N).fill(200));
  } finally {
    srv.close();
  }
});
