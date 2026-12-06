// tests/unit/helper-ai-gate.test.js — Search Helper AI calls (ctx.helper) through the real lib/ai.js gateway: a 3 s provider
// deadline, a per-broker per-minute cap, a per-process concurrency cap, and one telemetry row per call with its action id.
"use strict";

const AI = require("../../lib/ai");

// Fake SDK: "ok" answers at once, "hang" settles only when aborted (by the deadline).
function fakeClient(behaviour) {
  const calls = [];
  return {
    calls,
    models: {
      generateContent: ({ model, config }) => {
        calls.push(model);
        return new Promise((resolve, reject) => {
          config.abortSignal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
          if (behaviour === "ok") resolve({ text: "funnel", usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 3 } });
        });
      }
    }
  };
}

// The pool answers rate-limit upserts (one counter per bucket) and records operation_logs rows.
const logged = [];
const counters = new Map();
const pool = {
  query: async (sql, params) => {
    if (/web_rate_limits/.test(sql)) {
      const n = (counters.get(params[0]) || 0) + 1;
      counters.set(params[0], n);
      return { rows: [{ hits: n }] };
    }
    if (/^\s*INSERT INTO operation_logs/i.test(sql)) logged.push(params);
    return { rows: [] };
  }
};
const helperCtx = (brokerId, actionId) => ({ pool, helper: { brokerId, agencyId: "agency-1", actionId } });
const ask = (ctx) => AI.generateWithCascade({ contents: "q", operationType: "assistant", ctx });
const flush = () => new Promise((r) => setImmediate(r));
const logRow = (actionId) => {
  const row = logged.find((p) => JSON.parse(p[11]).action_id === actionId);
  return row && { status: row[3], errorCode: row[4], model: row[9], tokensIn: row[7], tokensOut: row[8], costUsd: row[10], durationMs: row[5], agency: row[0], broker: row[1] };
};

beforeEach(async () => {
  await flush();
  logged.length = 0;
});
afterEach(() => AI._setClientForTests(null));

test("task deadlines are unchanged for other features (helper's 3 s is only for helper calls)", () => {
  expect(AI.ROUTES.search_parse.deadlineMs).toBe(8000);
  expect(AI.ROUTES.audio_transcription.deadlineMs).toBe(25000);
  expect(AI.ROUTES.brochure_read.deadlineMs).toBe(60000);
  expect(AI.HELPER_AI_DEADLINE_MS).toBe(3000);
});

test("a helper call that hangs is stopped at 3 s and its failed row carries the action id", async () => {
  AI._setClientForTests(fakeClient("hang"));
  const started = Date.now();
  await expect(ask({ ...helperCtx("b-slow", "act-slow") })).rejects.toMatchObject({ code: "AI_DEADLINE" });
  const took = Date.now() - started;
  expect(took).toBeGreaterThanOrEqual(2900);
  expect(took).toBeLessThan(3800);
  await flush();
  expect(logRow("act-slow")).toMatchObject({ status: "failed", errorCode: "AI_DEADLINE", broker: "b-slow", agency: "agency-1" });
}, 15000);

test("a helper answer is logged once with model, usage, cost, latency and the action id", async () => {
  const client = fakeClient("ok");
  AI._setClientForTests(client);
  const out = await ask(helperCtx("b-ok", "act-ok"));
  expect(out.text).toBe("funnel");
  await flush();
  expect(logRow("act-ok")).toMatchObject({ status: "success", model: AI.TIERS[0], tokensIn: 10, tokensOut: 8 });
  expect(logRow("act-ok").costUsd).toBeGreaterThan(0);
  expect(logRow("act-ok").durationMs).toBeGreaterThanOrEqual(0);
  expect(logged.filter((p) => JSON.parse(p[11]).action_id === "act-ok")).toHaveLength(1);
  expect(client.calls).toEqual([AI.TIERS[0]]);
});

test("the 21st helper call for one broker in a minute is refused before any provider call", async () => {
  const client = fakeClient("ok");
  AI._setClientForTests(client);
  for (let i = 0; i < 20; i += 1) await ask(helperCtx("b-cap", `act-cap-${i}`));
  await expect(ask(helperCtx("b-cap", "act-cap-21"))).rejects.toMatchObject({ code: "AI_CAPPED" });
  expect(client.calls).toHaveLength(20);
  // Another broker is not held back by this one's cap.
  await expect(ask(helperCtx("b-other", "act-other"))).resolves.toMatchObject({ text: "funnel" });
});

test("a fifth helper call while four are in flight is refused at once; the four end at their deadline", async () => {
  AI._setClientForTests(fakeClient("hang"));
  const running = [1, 2, 3, 4].map((i) => ask(helperCtx(`b-conc-${i}`, `act-conc-${i}`)));
  await expect(ask(helperCtx("b-conc-5", "act-conc-5"))).rejects.toMatchObject({ code: "AI_CAPPED" });
  const settled = await Promise.allSettled(running);
  expect(settled.map((s) => s.reason?.code)).toEqual(["AI_DEADLINE", "AI_DEADLINE", "AI_DEADLINE", "AI_DEADLINE"]);
}, 15000);

test("contacts are masked before a prompt sees them; prices and words stay", () => {
  const { maskContacts } = require("../../domain/assistantFeedback");
  expect(maskContacts("شقة 3 أوض 01012345678 أو +20 100 123 4567 أو a@b.com بـ 5000000")).toBe("شقة 3 أوض # أو # أو @ بـ 5000000");
});
