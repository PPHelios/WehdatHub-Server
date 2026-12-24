// services/sampleOffice.js — The sample offices: a solo and a team office, in Arabic and in English, that anyone signed in
// can look around in before they have data of their own. View only.
// The offices live in tables of their own (the "sample" schema: copies of the tables they fill), never beside real ones, so
// jobs, counts, alerts and the owner's numbers don't see them. lib/viewGuard.js sends the reads of a sample request there.
// data/sample-offices.json holds the rows (scripts/build-sample-offices.js); the dates move forward every night.
"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { withTransaction } = require("../lib/db");
const ViewGuard = require("../lib/viewGuard");
const Checklist = require("../domain/checklist");

const FILE = path.join(__dirname, "..", "data", "sample-offices.json");
const HOUR = 3600 * 1000;
const LOCK = 74201226; // one instance loads or moves the dates at a time
const cairoDay = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" });
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / (24 * HOUR));
const quoted = (name) => `"${String(name).replaceAll('"', '""')}"`;

// Who opens what: a small file kept in memory without the rows.
let offices = null;
const readFile = () => fs.readFileSync(FILE, "utf8");
const officeList = () => (offices ||= JSON.parse(readFile()).offices);

/* ---------- loading ---------- */

/** What the loaded copy was made from: the file and the columns of the tables it fills. Another value means load again. */
async function versionOf(db, text, tables) {
  const { rows } = await db.query(
    "SELECT string_agg(table_name || '.' || column_name || ':' || udt_name || is_nullable, ',' ORDER BY table_name, ordinal_position) AS cols FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ANY($1::text[])",
    [tables]
  );
  return crypto.createHash("sha256").update(text).update(rows[0].cols || "").digest("hex").slice(0, 16);
}

/** Areas and compounds are kept by name in the file ("area:new cairo"): this database's own ids, or nothing when it has no such place. */
async function placeIds(db) {
  const { rows } = await db.query("SELECT id, 'area:' || name_key AS ref FROM areas UNION ALL SELECT id, 'place:' || name_key FROM map_places");
  const ids = new Map(rows.map((r) => [r.ref, r.id]));
  const isRef = (v) => typeof v === "string" && /^(area|place):/.test(v);
  return (v) => (Array.isArray(v) ? v.map((x) => (isRef(x) ? ids.get(x) : x)).filter((x) => x !== undefined) : isRef(v) ? ids.get(v) || null : v);
}

/** Moves every date of the sample offices, so "today" in them is today. */
async function moveDates(db, now) {
  const today = cairoDay(now);
  const { rows } = await db.query("SELECT day FROM sample.sample_state FOR UPDATE");
  const days = rows[0] ? daysBetween(rows[0].day, today) : 0;
  if (!days) return 0;
  const { rows: cols } = await db.query(
    `SELECT table_name AS t, array_agg(column_name::text) FILTER (WHERE data_type = 'date') AS dates, array_agg(column_name::text) FILTER (WHERE data_type <> 'date') AS times
       FROM information_schema.columns WHERE table_schema = 'sample' AND table_name <> 'sample_state' AND is_generated = 'NEVER'
        AND data_type IN ('date', 'timestamp with time zone', 'timestamp without time zone') GROUP BY table_name`
  );
  for (const { t, dates, times } of cols) {
    const set = [...(dates || []).map((c) => `${quoted(c)} = ${quoted(c)} + $1::int`), ...(times || []).map((c) => `${quoted(c)} = ${quoted(c)} + $1::int * interval '1 day'`)];
    await db.query(`UPDATE sample.${quoted(t)} SET ${set.join(", ")}`, [days]);
  }
  await db.query("UPDATE sample.sample_state SET day = $1", [today]);
  return days;
}

/** Loads the offices when this version of the app carries newer ones (or their tables changed), and brings the dates to today. */
async function prepare(pool, { now = new Date() } = {}) {
  const text = readFile();
  const { baseDay, tables } = JSON.parse(text);
  return withTransaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock($1)", [LOCK]);
    const version = await versionOf(db, text, Object.keys(tables));
    const { rows: there } = await db.query("SELECT to_regclass('sample.sample_state') IS NOT NULL AS ok");
    const loaded = there[0].ok ? (await db.query("SELECT version FROM sample.sample_state")).rows[0]?.version : null;
    if (loaded !== version) {
      await db.query("DROP SCHEMA IF EXISTS sample CASCADE");
      await db.query("CREATE SCHEMA sample");
      const own = await placeIds(db);
      for (const [t, { columns, rows }] of Object.entries(tables)) {
        await db.query(`CREATE TABLE sample.${quoted(t)} (LIKE public.${quoted(t)} INCLUDING ALL)`);
        const { rows: has } = await db.query("SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'sample' AND table_name = $1 AND is_generated = 'NEVER'", [t]);
        const cols = columns.filter((c) => has.some((h) => h.c === c));
        const list = cols.map(quoted).join(", ");
        const objects = rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, own(r[i])])));
        await db.query(`INSERT INTO sample.${quoted(t)} (${list}) SELECT ${list} FROM jsonb_populate_recordset(NULL::sample.${quoted(t)}, $1::jsonb)`, [JSON.stringify(objects)]);
      }
      await db.query("CREATE TABLE sample.sample_state (version text NOT NULL, day text NOT NULL)");
      await db.query("INSERT INTO sample.sample_state (version, day) VALUES ($1, $2)", [version, baseDay]);
    }
    const days = await moveDates(db, now);
    return { loaded: loaded !== version, days };
  }).then((r) => { ready.delete(pool); return r; });
}

/** Scheduler step: every hour, which moves the dates once a day, after midnight in Cairo. */
const datesJob = () => ({ name: "sample_office_dates", everyMs: HOUR, run: async ({ pool, now }) => ({ counts: { days: (await isReady(pool)) ? (await prepare(pool, { now })).days : 0 } }) });

/* ---------- looking around ---------- */

const ready = new WeakMap(); // pool → { at, ok }
/** True when the offices are loaded. A copy that failed to load hides the sample office instead of showing an empty one. */
async function isReady(pool) {
  const hit = ready.get(pool);
  if (hit && (hit.ok || Date.now() - hit.at < 60 * 1000)) return hit.ok;
  const ok = await pool.query("SELECT to_regclass('sample.sample_state') IS NOT NULL AS ok").then(({ rows }) => rows[0].ok, () => false);
  ready.set(pool, { at: Date.now(), ok });
  return ok;
}

const ROLE_AS = { admin: "manager", agent: "broker" };

/**
 * The session as it looks inside the sample office: the office of the person's kind and language, seen as its person with the same
 * role, under the person's own name. sample_of is the real account. Null when there is nothing to show.
 */
async function enter(pool, session) {
  const real = session?.broker;
  if (!real?.agency_id || !(await isReady(pool))) return null;
  const workspace = await require("../lib/workspace").stateOf(pool, real.agency_id, { role: real.role }).catch(() => null);
  const kind = Checklist.kindOf({ ...real, workspace }) === "solo" ? "solo" : "team";
  const lang = real.preferred_lang === "en" ? "en" : "ar";
  const office = officeList().find((o) => o.kind === kind && o.lang === lang);
  const id = office.people[ROLE_AS[real.role] || real.role] || office.people.broker || office.people.owner;
  return ViewGuard.runSample(async () => {
    const { rows } = await pool.query(
      `SELECT b.id, b.agency_id, b.phone_number, b.phone_normalized, b.contact_phone, b.role, b.is_active, b.avatar_path, a.name AS agency_name, a.slug, a.phone AS agency_phone
         FROM brokers b JOIN agencies a ON a.id = b.agency_id WHERE b.id = $1 AND b.agency_id = $2`,
      [id, office.agencyId]
    );
    if (!rows[0]) return null;
    const { agency_name: name, slug, agency_phone: phone, ...person } = rows[0];
    return {
      ...session,
      broker: { ...person, name: real.name, avatar_path: real.avatar_path, preferred_lang: lang, view_of: real.agency_id, sample_of: real },
      agency: { id: person.agency_id, name, slug, logo_url: null, phone }
    };
  });
}

/** What someone reads when they try to change or contact something in the sample office. */
const viewOnly = (lang) => (lang === "en" ? "This is a sample office, so nothing here can be changed or contacted. Go back to your account to do it for real." : "ده مكتب تجريبي للمشاهدة بس، فمفيش حاجة بتتغير أو حد بيتكلم منه. ارجع لحسابك علشان تعملها بجد.");

// The website: a cookie holding the person's own id, so another account on the same browser never starts inside the sample.
const COOKIE = "wh_sample";

/** Whether this request may run in the sample office: reads, and questions to the assistant (which write nothing there). */
const allowed = (method, url) => method === "GET" || method === "HEAD" || require("../lib/testRole").viewPostAllowed(method, url);

module.exports = { prepare, moveDates, datesJob, isReady, enter, viewOnly, allowed, COOKIE };
