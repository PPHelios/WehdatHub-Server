// tests/load/preload.js — Load test only (never loaded in production): the server runs as `node -r /load/preload.js server.js`.
// It fakes only what lives outside the server, so every line of app code still runs:
// - Gemini: lib/ai's own test hook gets a fake client that answers after 1 to 3 seconds, like the real one (credits, quotas and
//   operation_logs still run for real). No Gemini call leaves the machine, so no AI credit is spent.
// - Telegram Bot API and R2 storage: global fetch answers them locally (thumbnails, flyers and uploads still do their real work).
// - Any other outside address is refused, so nothing in a test run can reach a paid service.
"use strict";

const { AsyncLocalStorage } = require("async_hooks");
const APP = process.env.LOAD_APP_DIR || "/app";
const sharp = require(`${APP}/node_modules/sharp`);

const opStore = new AsyncLocalStorage();
const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener?.("abort", () => {
      clearTimeout(t);
      reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    });
  });
// Answer times like live Gemini: short text jobs (Flash-Lite) 0.4-1.2 s, voice notes and listings (Flash) 1-3 s.
const QUICK = new Set(["search_parse", "lead_update", "lead_extraction"]);
const aiDelay = (op) => (QUICK.has(op) ? 400 + Math.floor(Math.random() * 800) : 1000 + Math.floor(Math.random() * 2000));

/* ---------------- Telegram and R2 ---------------- */
let photo = null; // one realistic camera-size JPEG, made once
const photoBytes = async () =>
  (photo ||= await sharp({ create: { width: 1280, height: 960, channels: 3, background: { r: 120, g: 130, b: 140 }, noise: { type: "gaussian", mean: 128, sigma: 40 } } })
    .jpeg({ quality: 80 })
    .toBuffer());
const VOICE = Buffer.alloc(24000, 7); // stands in for an 8 second OGG note; the fake AI never reads it

const realFetch = globalThis.fetch;
let msgId = 0;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const stored = new Map(); // key -> size; capped so the fake never grows the server's memory
const KEEP = 5000;
const PUBLIC_PHOTOS = (() => {
  try {
    return new URL(process.env.R2_PUBLIC_URL || "https://none.invalid").hostname;
  } catch {
    return "none.invalid";
  }
})();

async function telegram(url, init) {
  const path = url.pathname;
  if (path.startsWith("/file/")) {
    const isVoice = path.includes("/voice/");
    return new Response(isVoice ? VOICE : await photoBytes(), { headers: { "Content-Type": isVoice ? "audio/ogg" : "image/jpeg" } });
  }
  const method = path.split("/").pop();
  let params = {};
  try {
    params = init?.body && typeof init.body === "string" ? JSON.parse(init.body) : {};
  } catch {
    params = {};
  }
  if (method === "getFile") {
    const id = String(params.file_id || "");
    return json({ ok: true, result: { file_id: id, file_unique_id: id, file_size: 200000, file_path: id.startsWith("voice") ? `voice/${id}.oga` : `photos/${id}.jpg` } });
  }
  if (method === "getMe") return json({ ok: true, result: { id: 1, is_bot: true, first_name: "Load", username: "load_test_bot" } });
  if (/^(send|edit|copy|forward)/.test(method)) {
    return json({ ok: true, result: { message_id: ++msgId, date: Math.floor(Date.now() / 1000), chat: { id: Number(params.chat_id) || 0, type: "private" }, text: params.text || "" } });
  }
  return json({ ok: true, result: true });
}

async function r2(url, init) {
  const key = decodeURIComponent(url.pathname.split("/").slice(2).join("/"));
  const method = String(init?.method || "GET").toUpperCase();
  if (method === "PUT") {
    if (stored.size >= KEEP) stored.delete(stored.keys().next().value);
    stored.set(key, 1);
    return new Response("", { status: 200 });
  }
  if (method === "DELETE") {
    stored.delete(key);
    return new Response("", { status: 204 });
  }
  if (method === "POST") return new Response("<DeleteResult></DeleteResult>", { status: 200, headers: { "Content-Type": "application/xml" } });
  // Every key reads back as the sample photo (the seed's photos were never uploaded).
  const body = await photoBytes();
  return new Response(method === "HEAD" ? null : body, { status: 200, headers: { "Content-Type": "image/jpeg", "Content-Length": String(body.length) } });
}

globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input.url || String(input));
  const reqInit = init || (typeof input === "object" && input.method ? { method: input.method } : undefined);
  if (url.hostname === "api.telegram.org") return telegram(url, reqInit);
  if (url.hostname.endsWith(".r2.cloudflarestorage.com")) return r2(url, reqInit);
  if (url.hostname === PUBLIC_PHOTOS) return r2(url, { method: "GET" });
  if (["127.0.0.1", "localhost", "app"].includes(url.hostname)) return realFetch(input, init);
  throw new Error(`load test: outside address refused (${url.hostname})`);
};

/* ---------------- Gemini ---------------- */
const nextFriday = () => {
  const d = new Date(Date.now() + 2 * 3600e3);
  d.setUTCDate(d.getUTCDate() + ((12 - d.getUTCDay()) % 7 || 7));
  return d.toISOString().slice(0, 10);
};
const ANSWERS = {
  audio_transcription: () => "شقة للبيع في هايد بارك 150 متر 3 غرف بسعر 8 مليون",
  transcribe: () => "شقة للبيع في هايد بارك 150 متر 3 غرف بسعر 8 مليون",
  listing_extraction: () => ({ listing_type: "sale", market: "resale", property_type: "apartment", compound: "Hyde Park", area_value: 150, bedrooms: 3, bathrooms: 2, price_value: 8500000 }),
  search_parse: () => ({ intent: "search", filters: { property_type: "apartment", bedrooms: 3 }, locations: [], location_terms: [] }),
  lead_update: () => ({ lead_name: null, contacted: true, stage: "interested", lost_reason: null, follow_up: { date: nextFriday(), time: "17:00", kind: "call", unit_code: null }, note: "متابعة" }),
  lead_extraction: () => ({ name: "عميل تجربة", phone: "+201011112222", kind: "buyer", note: "عايز شقة" })
};
const isAudio = (contents) => JSON.stringify(contents || "").includes('"audio/');
const fakeClient = {
  models: {
    generateContent: async ({ contents, config = {} }) => {
      const op = isAudio(contents) && !opStore.getStore()?.op?.includes("extraction") ? "audio_transcription" : opStore.getStore()?.op;
      await sleep(aiDelay(op), config.abortSignal);
      const make = ANSWERS[op];
      const out = make ? make() : config.responseMimeType === "application/json" ? {} : "تمام";
      const text = typeof out === "string" ? out : JSON.stringify(out);
      return { text, candidates: [{ content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: 800, candidatesTokenCount: 120, totalTokenCount: 920 } };
    }
  }
};
const AI = require(`${APP}/lib/ai`);
AI._setClientForTests(fakeClient);
const realCascade = AI.generateWithCascade;
AI.generateWithCascade = (params = {}) => opStore.run({ op: params.operationType || "ai_generation" }, () => realCascade(params));

console.log("[load] fakes on: Gemini, Telegram and R2 answer locally; other outside addresses are refused");
