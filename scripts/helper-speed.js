#!/usr/bin/env node
// scripts/helper-speed.js — Search Helper speed check. Sends fixed questions through POST /api/v1/assistant/query on the test
// harness (in-memory database built from db/schema.sql, fake AI, Supabase, WhatsApp and Telegram) and prints the server time
// p50 / p95. Exit code 1 when a request fails or p95 is over the target. Usage: node scripts/helper-speed.js [--rounds 6] [--target 800]
"use strict";

const path = require("path");
const crypto = require("crypto");
const { performance } = require("perf_hooks");

const ROOT = path.join(__dirname, "..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? Number(process.argv[i + 1]) : fallback;
};
const ROUNDS = arg("rounds", 6);
const TARGET_MS = arg("target", 800);

// The edges the test suite mocks (tests/harness/app.js header), put in the module cache before the app loads.
// fake-whatsapp reads the real module through jest.requireActual, so that is provided here.
global.jest = { requireActual: (p) => require(path.join(ROOT, "tests/harness", p)) };
for (const [mod, fake] of [["lib/ai", "fake-ai"], ["lib/whatsapp", "fake-whatsapp"], ["lib/telegram", "fake-telegram"], ["lib/supabase", "fake-supabase"]]) {
  const file = require.resolve(path.join(ROOT, mod));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: require(path.join(ROOT, "tests/harness", fake)) };
}

const request = require("supertest");
const { createHarness, closeHarness } = require(path.join(ROOT, "tests/harness/app"));
const { seedSharedHelperFixture, IDS } = require(path.join(ROOT, "tests/fixtures/sharedHelperFixture"));
const WebAuth = require(path.join(ROOT, "lib/webAuth"));
const AI = require(path.join(ROOT, "lib/ai"));

// Twenty fixed questions in Egyptian Arabic and English, covering funnel, arrivals, calls, follow-ups, viewings, units and the
// no-answer paths. Each is sent with a new action id, so every request is a new charge and a full answer.
const QUESTIONS = [
  "الفانل عامل إيه؟", "عندنا كام ليد في الفانل", "جالنا كام ليد النهارده", "كام ليد دخلو التفاود النهارده؟",
  "متبعات متأخره عندى", "How many calls did I make today", "Show the lead pipeline", "حالة الليدز ايه",
  "شغلي النهارده", "مكالمات متأخرة", "جالنا كام ليد امبارح", "جالنا كام ليد الاسبوع ده",
  "معاينات متأخرة", "عندي كام ليد في الفانل؟", "فريقي جاله كام ليد النهارده؟", "شقة 3 أوض في زايد",
  "ليدز جديدة", "overdoue folow ups", "كام ليد مفتوح عندنا؟", "What needs my attention today"
];
const WHO = ["owner", "dina", "mona", "sara"]; // round-robin, so no broker passes the per-minute search limit

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] : NaN);
const fmt = (n) => (Number.isFinite(n) ? n.toFixed(1) : "n/a");

async function main() {
  const h = await createHarness();
  await seedSharedHelperFixture(h.pool);
  AI.respond(() => "funnel"); // a stand-in for the provider: only used when a question reaches the AI fallback
  const app = h.app.app;

  const tokens = {};
  for (const who of WHO) {
    const b = (await h.query("SELECT * FROM brokers WHERE id = $1", [IDS.ACTORS[who]]))[0];
    const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
    const res = await request(app).post("/api/v1/auth/code/verify").send({ phone: b.phone_number, code });
    if (res.status !== 200) throw new Error(`sign-in failed for ${who}: ${res.status}`);
    tokens[who] = res.body.token;
  }

  const samples = [];
  let n = 0;
  for (let round = 0; round < ROUNDS; round += 1) {
    for (const q of QUESTIONS) {
      const who = WHO[n % WHO.length];
      n += 1;
      const t0 = performance.now();
      const res = await request(app)
        .post("/api/v1/assistant/query")
        .set({ Authorization: `Bearer ${tokens[who]}` })
        .send({ q, mode: "auto", actionId: crypto.randomUUID() });
      samples.push({ ms: performance.now() - t0, status: res.status, cold: round === 0 });
    }
  }

  const ok = samples.filter((s) => s.status === 200).map((s) => s.ms).sort((a, b) => a - b);
  const warm = samples.filter((s) => s.status === 200 && !s.cold).map((s) => s.ms).sort((a, b) => a - b);
  const cold = samples.filter((s) => s.status === 200 && s.cold).map((s) => s.ms).sort((a, b) => a - b);
  const failed = samples.length - ok.length;
  const p95 = pct(ok, 0.95);

  console.log(`Search Helper speed check: ${samples.length} requests (${QUESTIONS.length} fixed questions x ${ROUNDS} rounds), ${failed} not 200`);
  console.log("Measure: in-process server time per POST /api/v1/assistant/query (auth, credits, answer, save), supertest, no network.");
  console.log(`all    p50 ${fmt(pct(ok, 0.5))} ms   p95 ${fmt(p95)} ms   max ${fmt(ok[ok.length - 1])} ms`);
  console.log(`cold   p50 ${fmt(pct(cold, 0.5))} ms   p95 ${fmt(pct(cold, 0.95))} ms   (first round)`);
  console.log(`warm   p50 ${fmt(pct(warm, 0.5))} ms   p95 ${fmt(pct(warm, 0.95))} ms   (later rounds)`);
  const pass = failed === 0 && p95 <= TARGET_MS;
  console.log(`target p95 <= ${TARGET_MS} ms: ${pass ? "PASS" : "FAIL"}`);
  await closeHarness();
  process.exit(pass ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await closeHarness().catch(() => {});
  process.exit(1);
});
