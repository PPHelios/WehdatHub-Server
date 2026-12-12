// tests/load/k6/traffic.js — Load test only: brokers using WehdatHub in a busy hour. Each virtual user is one online broker.
// Per hour an online broker opens Today or the units list 3 times, searches 6, opens a unit 10, updates a lead 4, adds a unit with
// AI 1, sends a voice note 0.5, uploads a photo 2 and makes a flyer 0.3; owners and managers also open the dashboard twice.
// Env: BASE (server address), VUS (online brokers), DURATION (e.g. 10m), LABEL (names the summary file), USERS (users.json path),
//      TG_SECRET (the Telegram webhook secret), OUT_DIR (where the summary goes).
import http from "k6/http";
import { check, sleep } from "k6";
import { SharedArray } from "k6/data";
import { Rate, Counter } from "k6/metrics";

const BASE = __ENV.BASE || "http://127.0.0.1:3000";
const users = new SharedArray("users", () => JSON.parse(open(__ENV.USERS || "/out/users.json")));
const serverErrors = new Rate("server_errors");
const limited = new Counter("rate_limited");
const flyerBusy = new Rate("flyer_busy");

const ROUTES = ["today", "units list", "search", "unit", "lead", "lead note", "lead contacted", "unit form", "add unit with AI", "telegram voice", "telegram photo", "flyer", "dashboard"];

export const options = {
  scenarios: { brokers: { executor: "constant-vus", vus: Number(__ENV.VUS || 10), duration: __ENV.DURATION || "2m", gracefulStop: "30s" } },
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max", "count"],
  // These thresholds only make the summary list each kind; pass or fail is judged afterwards (tests/load/judge.js).
  thresholds: {
    "http_req_duration{kind:page}": ["p(95)<800"],
    "http_req_duration{kind:search}": ["p(95)<1500"],
    "http_req_duration{kind:write}": ["p(95)<800"],
    "http_req_duration{kind:ai}": ["p(95)<10000"],
    "http_req_duration{kind:telegram}": ["p(95)<800"],
    "http_req_duration{kind:flyer}": ["p(95)<30000"],
    server_errors: ["rate<0.01"],
    // One entry per route, so the summary has each route's own times (the slowest routes in the report).
    ...Object.fromEntries(ROUTES.map((n) => [`http_req_duration{name:${n}}`, ["max>=0"]]))
  },
  discardResponseBodies: false,
  noCookiesReset: true
};

const SMOKE = __ENV.SMOKE === "1";
const SEARCHES = ["شقة 3 غرف", "فيلا للبيع", "شقة للايجار", "Compound 12", "دوبلكس", "شقة 150 متر", "ستوديو", "مكتب للايجار"];
const ACTIONS = [
  ["today", 3], ["search", 6], ["unit", 10], ["lead", 4], ["ai_add", 1], ["voice", 0.5], ["photo", 2], ["flyer", 0.3], ["dashboard", 2]
];
const PER_HOUR = (manager) => ACTIONS.reduce((s, [a, w]) => s + (a === "dashboard" && !manager ? 0 : w), 0);
const any = (list) => list[Math.floor(Math.random() * list.length)];

let errorsLogged = 0;
function record(res, kind) {
  const bad = res.status === 0 || res.status >= 500;
  serverErrors.add(bad, { kind });
  // Name the first few failures in the log, so a red run says which page broke.
  if (bad && errorsLogged++ < 20) console.error(`server error: ${res.request.method} ${res.url.replace(BASE, "")} -> ${res.status} ${res.error || ""} ${String(res.body || "").slice(0, 160).replace(/\s+/g, " ")}`);
  if (res.status === 429) limited.add(1, { kind });
  check(res, { [`${kind} answered`]: (r) => r.status > 0 && r.status < 500 });
  return res;
}
const get = (path, kind, name) => record(http.get(`${BASE}${path}`, { tags: { kind, name }, redirects: 3 }), kind);
const post = (path, body, kind, name, u) =>
  record(http.post(`${BASE}${path}`, body, { tags: { kind, name }, redirects: 0, headers: { "X-CSRF-Token": u.csrf } }), kind);

let me = null;
let seq = 0;
function tgUpdate(u, fields) {
  const updateId = Date.now() * 1000 + (__VU % 1000);
  const msg = { message_id: ++seq, from: { id: u.tg, is_bot: false, first_name: "Load" }, chat: { id: u.tg, type: "private" }, date: Math.floor(Date.now() / 1000), ...fields };
  return record(
    http.post(`${BASE}/telegram/webhook`, JSON.stringify({ update_id: updateId, message: msg }), {
      tags: { kind: "telegram", name: fields.voice ? "telegram voice" : "telegram photo" },
      headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": __ENV.TG_SECRET }
    }),
    "telegram"
  );
}

const DO = {
  today: (u) => (Math.random() < 0.5 ? get("/app/", "page", "today") : get(`/app/units?page=${1 + Math.floor(Math.random() * 3)}`, "page", "units list")),
  search: () => get(`/app/search?q=${encodeURIComponent(any(SEARCHES))}`, "search", "search"),
  unit: (u) => get(`/app/units/${any(u.units)}`, "page", "unit"),
  lead: (u) => {
    const ref = any(u.leads);
    get(`/app/leads/${ref}`, "page", "lead");
    sleep(5 + Math.random() * 10);
    if (Math.random() < 0.5) post(`/app/leads/${ref}/note`, { text: "كلمته وهيرد عليا بكرة" }, "write", "lead note", u);
    else post(`/app/leads/${ref}/contacted`, { outcome: "" }, "write", "lead contacted", u);
  },
  ai_add: (u) => {
    get("/app/units/new", "page", "unit form");
    sleep(10 + Math.random() * 20);
    post("/app/units/extract", { describe: "شقة للبيع في هايد بارك 150 متر 3 غرف 2 حمام بسعر 8 مليون ونص تشطيب سوبر لوكس", _csrf: u.csrf }, "ai", "add unit with AI", u);
  },
  voice: (u) => tgUpdate(u, { voice: { file_id: `voice_${__VU}_${seq}`, file_unique_id: `v${__VU}${seq}`, duration: 8, mime_type: "audio/ogg", file_size: 24000 } }),
  photo: (u) => tgUpdate(u, { photo: [{ file_id: `photo_${__VU}_${seq}`, file_unique_id: `p${__VU}${seq}`, width: 1280, height: 960, file_size: 200000 }] }),
  flyer: (u) => {
    const res = get(`/app/units/${any(u.units)}/flyer?make=1&theme=dark`, "flyer", "flyer");
    if (res.status === 200) flyerBusy.add(!String(res.body || "").includes("data-flyer-image"));
  },
  dashboard: () => get("/app/dashboard", "page", "dashboard")
};

function pickAction(manager) {
  let r = Math.random() * PER_HOUR(manager);
  for (const [a, w] of ACTIONS) {
    if (a === "dashboard" && !manager) continue;
    if ((r -= w) <= 0) return a;
  }
  return "unit";
}

export default function () {
  if (!me) {
    me = users[(__VU - 1) % users.length];
    http.cookieJar().set(BASE, "aq_sid", me.sid, { path: "/" });
    sleep(Math.random() * (SMOKE ? 5 : 60)); // online brokers don't all start at the same second
  }
  const manager = me.role === "owner" || me.role === "manager";
  if (SMOKE) { // smoke run: every broker walks through every kind of action in turn, a few seconds apart
    const a = ACTIONS[(__VU + __ITER) % ACTIONS.length][0];
    DO[a === "dashboard" && !manager ? "unit" : a](me);
    sleep(5);
    return;
  }
  DO[pickAction(manager)](me);
  // Wait like a person: on average an hour holds PER_HOUR actions.
  const mean = 3600 / PER_HOUR(manager);
  sleep(mean * (0.5 + Math.random()));
}

export function handleSummary(data) {
  const out = `${__ENV.OUT_DIR || "/out"}/k6-${__ENV.LABEL || "run"}.json`;
  return { [out]: JSON.stringify(data) };
}
