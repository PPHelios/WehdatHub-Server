// tests/unit/eval-keys.test.js — The AI eval must not use the production key unless explicitly allowed.
"use strict";

const { resolveEvalKeys } = require("../eval/keys");

const env = { GEMINI_API_KEY: "prod-key", GEMINI_EVAL_API_KEY: "eval-key", OTHER_EVAL_KEY: "other-key" };

test("uses a separate eval key by default", () => {
  const r = resolveEvalKeys({ keyEnvs: "GEMINI_EVAL_API_KEY" }, env);
  expect(r.keys).toEqual([{ name: "GEMINI_EVAL_API_KEY", key: "eval-key", isProd: false }]);
});

test("refuses the production key by name without the flag", () => {
  const r = resolveEvalKeys({ keyEnvs: "GEMINI_API_KEY" }, env);
  expect(r.error).toMatch(/must differ from the production/);
});

test("refuses a second env var that holds the production key value", () => {
  const r = resolveEvalKeys({ keyEnvs: "COPY_KEY" }, { GEMINI_API_KEY: "prod-key", COPY_KEY: "prod-key" });
  expect(r.error).toMatch(/must differ from the production/);
});

test("allows the production key only with allowProdKey", () => {
  const r = resolveEvalKeys({ keyEnvs: "GEMINI_API_KEY", allowProdKey: true }, env);
  expect(r.keys).toEqual([{ name: "GEMINI_API_KEY", key: "prod-key", isProd: true }]);
});

test("fails when a named key is missing or blank", () => {
  expect(resolveEvalKeys({ keyEnvs: "NOPE" }, env).error).toMatch(/NOPE is not set/);
  expect(resolveEvalKeys({ keyEnvs: "GEMINI_EVAL_API_KEY" }, { GEMINI_EVAL_API_KEY: "  " }).error).toMatch(/is not set/);
});

test("keeps the key order for rotation across several eval keys", () => {
  const r = resolveEvalKeys({ keyEnvs: "GEMINI_EVAL_API_KEY,OTHER_EVAL_KEY" }, env);
  expect(r.keys.map((k) => k.name)).toEqual(["GEMINI_EVAL_API_KEY", "OTHER_EVAL_KEY"]);
});
