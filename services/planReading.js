// services/planReading.js — A developer's payment plans file read by AI into a preview on the project (F21). Managers
// upload a PDF (pages picked), photos, or an Excel/CSV sheet on the project's Payment plans section; it uses the same
// owner switch, monthly page allowance and shared page cache as price lists (services/priceReading.js; a sheet counts
// as one page). The file is kept under Materials (internal). The plans wait in projects.plans_draft until the manager
// ticks, edits and saves them as ordinary plans (services/catalogue.js savePlan), or discards them.
"use strict";

const crypto = require("crypto");
const P = require("../domain/planReading");
const PriceReading = require("./priceReading");
const Catalogue = require("./catalogue");
const Sheets = require("../lib/sheets");
const { isManager } = require("../lib/authz");

const SHEET_RE = /\.(xlsx|csv)$/i;
const MAX_SHEET_CHARS = 30000;

async function projectOf(db, actor, projectId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(projectId || ""))) return null;
  const { rows } = await db.query("SELECT * FROM projects WHERE id = $1 AND agency_id = $2", [projectId, actor.agency_id]);
  return rows[0] || null;
}

/** An Excel or CSV sheet as one text page (tab-separated rows). */
async function sheetPage(file) {
  let tabs;
  try {
    if (/\.csv$/i.test(file.originalname || "") || /csv|text\/plain/.test(file.mimetype || "")) tabs = [{ name: "", rows: Sheets.parseCsv(Sheets.decodeText(file.buffer)).map((r) => ({ values: r.values })) }];
    // Step 4: every tab of a workbook, each under its tab name (developers often split plans across tabs).
    else tabs = await Sheets.xlsxSheets(file.buffer);
  } catch (e) {
    return { error: e.code || "NOT_XLSX" };
  }
  const lines = [];
  for (const tab of tabs) {
    const body = tab.rows
      .map((r) => (r.values || []).slice(1).map((c) => (c instanceof Date ? c.toISOString().slice(0, 10) : c ?? "")).join("\t").trim())
      .filter(Boolean);
    if (body.length) lines.push(...(tab.name ? [`# ${tab.name}`] : []), ...body);
  }
  const text = lines.join("\n").slice(0, MAX_SHEET_CHARS);
  if (!text) return { error: "NO_PLANS" };
  const fingerprint = `${P.VERSION}:sheet:${crypto.createHash("sha256").update(text).digest("hex")}`;
  return { list: [{ label: 1, mime: "text/plain", data: Buffer.from(text, "utf8"), fingerprint }], pdf: null };
}

/** The project's notes (and the developer's usual terms) as one text page. */
async function notesPage(db, project) {
  const { rows } = project.developer_id ? await db.query("SELECT usual_payment_terms FROM developers WHERE id = $1 AND agency_id = $2", [project.developer_id, project.agency_id]) : { rows: [] };
  const text = [project.notes, rows[0]?.usual_payment_terms].filter((v) => String(v || "").trim()).join("\n").slice(0, MAX_SHEET_CHARS);
  if (!text) return { error: "NO_PLANS" };
  const fingerprint = `${P.VERSION}:notes:${crypto.createHash("sha256").update(text).digest("hex")}`;
  return { list: [{ label: 1, mime: "text/plain", data: Buffer.from(text, "utf8"), fingerprint }], pdf: null };
}

/**
 * Reads the file (or, with fromNotes, the project's notes) into a preview of plans (kept on the project) and keeps the file under Materials.
 * @returns {Promise<{ ok, plans, cut, read, reused, failed } | { error, left?, needed? }>} cut = plans found past the most shown.
 */
async function read(pool, actor, projectId, { files = [], pages = "", fromNotes = false } = {}, { now = new Date() } = {}) {
  if (!isManager(actor)) return { error: "forbidden" };
  const project = await projectOf(pool, actor, projectId);
  if (!project) return { error: "not_found" };
  if (!(await PriceReading.settingOf(pool, actor.agency_id)).enabled) return { error: "OFF" };
  if (!files.length && !fromNotes) return { error: "NO_FILE" };
  const sheet = files.find((f) => SHEET_RE.test(f.originalname || ""));
  if (sheet && files.length > 1) return { error: "ONE_PDF" };
  const got = fromNotes ? await notesPage(pool, project) : sheet ? await sheetPage(sheet) : await PriceReading.pagesOf(files, pages, { version: P.VERSION, maxPages: P.MAX_PAGES });
  if (got.error) return got;
  const r = await PriceReading.readPages(pool, actor, project.id, got.list, { prompt: P.PROMPT, parse: P.plansFromAnswer, operationType: "plans_read", now });
  if (r.error) return r;
  if (r.failed.length === got.list.length) return { error: "AI_FAILED" };
  const found = P.uniquePlans(got.list.map((p) => r.results.get(p.fingerprint) || []));
  const plans = found.slice(0, P.MAX_PLANS);
  const cut = found.length - plans.length;
  if (!plans.length) return { error: "NO_PLANS", failed: r.failed };

  // The file stays with the project's materials (internal). A sheet is kept as is; a PDF or photos as uploaded.
  const fileName = fromNotes ? "" : String((sheet || got.pdf || files[0]).originalname || "plans").slice(0, 200);
  for (const f of fromNotes || sheet ? [] : files.slice(0, P.MAX_PAGES)) await Catalogue.uploadMaterial(pool, actor, project.id, f, { label: `💳 ${String(f.originalname || "plans").slice(0, 70)}`, kind: "other" });
  if (sheet) await Catalogue.uploadMaterial(pool, actor, project.id, sheet, { label: `💳 ${fileName.slice(0, 70)}`, kind: "other" });

  const draft = { plans, cut, applied: project.plans_draft?.applied || null, file_name: fileName, from_notes: fromNotes, pages: got.list.map((p) => p.label), failed: r.failed, read_at: now.toISOString() };
  await pool.query("UPDATE projects SET plans_draft = $3::jsonb WHERE id = $1 AND agency_id = $2", [project.id, actor.agency_id, JSON.stringify(draft)]);
  return { ok: true, plans, cut, read: r.read, reused: r.reused, failed: r.failed };
}

/**
 * Saves the ticked plans (body: pick = indexes; name_<i>, down_<i>, years_<i>, frequency_<i>, discount_<i>,
 * maintenance_<i> edits) as the project's plans and clears the preview.
 * @returns {Promise<{ ok, saved, failed: [{ name, error, field? }] } | { error }>}
 */
async function apply(pool, actor, projectId, body = {}) {
  if (!isManager(actor)) return { error: "forbidden" };
  const project = await projectOf(pool, actor, projectId);
  if (!project) return { error: "not_found" };
  const plans = project.plans_draft?.plans || [];
  if (!plans.length) return { error: "NO_PLANS" };
  const picked = new Set([].concat(body.pick ?? []).map(Number));
  let saved = 0;
  const failed = [];
  for (const [i, p] of plans.entries()) {
    if (!picked.has(i)) continue;
    const input = P.formInput(p);
    const edit = (k, field) => {
      if (body[`${k}_${i}`] !== undefined) input[field] = body[`${k}_${i}`];
    };
    edit("name", "name");
    edit("down", "down_payment_pct");
    edit("years", "years");
    edit("frequency", "frequency");
    edit("discount", "discount_pct");
    edit("maintenance", "maintenance_pct");
    const r = await Catalogue.savePlan(pool, actor, project.id, input);
    if (r.ok) saved++;
    else failed.push({ name: String(input.name || p.name), error: r.error, field: r.field });
  }
  // The preview goes; the file's name and date stay for the assistant (F22).
  if (!failed.length && saved) {
    const d = project.plans_draft;
    const applied = { file_name: d.file_name, read_at: d.read_at, applied_at: new Date().toISOString() };
    await pool.query("UPDATE projects SET plans_draft = $2::jsonb WHERE id = $1", [project.id, JSON.stringify({ plans: [], applied })]);
  }
  return { ok: true, saved, failed };
}

async function discard(pool, actor, projectId) {
  if (!isManager(actor)) return { error: "forbidden" };
  const project = await projectOf(pool, actor, projectId);
  if (!project) return { error: "not_found" };
  const applied = project.plans_draft?.applied;
  await pool.query("UPDATE projects SET plans_draft = $2::jsonb WHERE id = $1", [project.id, applied ? JSON.stringify({ plans: [], applied }) : null]);
  return { ok: true };
}

module.exports = { read, apply, discard };
