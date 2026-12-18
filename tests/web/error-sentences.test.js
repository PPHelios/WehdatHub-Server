// tests/web/error-sentences.test.js — The website shows the server's error sentences, as the app does (lib/errorText.js):
// a bare refusal reads as a sentence in the person's language, and a JSON error carries a `message`.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const ErrorText = require("../../lib/errorText");

jest.setTimeout(60000);

let h;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

test("a refused language reads as the 'not valid' sentence, in Arabic and then in English", async () => {
  const { agent, csrf } = await signIn(h, "broker");
  const ar = await agent.post("/app/settings/site-language").type("form").send({ _csrf: csrf, lang: "fr", autosave: "1" });
  expect(ar.status).toBe(400);
  expect(ar.headers["content-type"]).toMatch(/^text\/plain/);
  expect(ar.text).toBe(ErrorText.of("invalid", "ar"));

  expect((await agent.post("/app/settings/site-language").type("form").send({ _csrf: csrf, lang: "en", autosave: "1" })).status).toBe(204);
  const en = await agent.post("/app/settings/site-language").type("form").send({ _csrf: csrf, lang: "fr", autosave: "1" });
  expect(en.text).toBe("That value is not valid.");
});

test("the same middleware gives a JSON error its sentence and leaves a success alone", () => {
  const mw = ErrorText.middleware(() => "en", { plainStatus: true });
  const sent = [];
  const res = {
    statusCode: 200,
    json(b) { sent.push(b); return this; },
    sendStatus(c) { sent.push(c); return this; },
    status(c) { this.statusCode = c; return this; },
    type() { return this; },
    send(t) { sent.push(t); return this; }
  };
  mw({}, res, () => {});
  res.json({ ok: true });
  res.statusCode = 409;
  res.json({ error: "conflict" });
  res.sendStatus(204);
  res.sendStatus(403);
  expect(sent).toEqual([{ ok: true }, { error: "conflict", message: ErrorText.of("conflict", "en") }, 204, "Not allowed."]);
});
