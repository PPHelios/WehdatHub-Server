// tests/eval/keys.js — Picks the Gemini keys an AI eval may use. Pure: no env reads, no exit.
// Default: the eval must never use the production GEMINI_API_KEY (it starves the live bot).
// allowProdKey (--allow-prod-key): explicit, per-run exception; the prod key then counts as an eval key.
"use strict";

function resolveEvalKeys({ keyEnvs = "GEMINI_EVAL_API_KEY", allowProdKey = false } = {}, env = {}) {
  const prodKey = String(env.GEMINI_API_KEY || "").trim();
  const keys = [];
  for (const name of String(keyEnvs).split(",").map((s) => s.trim()).filter(Boolean)) {
    const key = String(env[name] || "").trim();
    if (!key) return { error: `${name} is not set. Add a key from a separate Google AI Studio project to .env.` };
    const isProd = name === "GEMINI_API_KEY" || (prodKey && key === prodKey);
    if (isProd && !allowProdKey) return { error: "Eval keys must differ from the production GEMINI_API_KEY (pass --allow-prod-key for one explicit run)." };
    keys.push({ name, key, isProd });
  }
  if (!keys.length) return { error: "No eval key names given." };
  return { keys };
}

module.exports = { resolveEvalKeys };
