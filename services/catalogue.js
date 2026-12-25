// services/catalogue.js — The developer catalogue (Release A, C1), per agency: developers, projects with phases,
// payment plans (with extra fees) and materials (links, client-visible or internal, checked weekly).
// Managers edit; every broker reads. A developer's sales contact and internal links are for the agency only.
// A project's units stay ordinary listings: their payment_terms.plans are kept in step with the project's plans
// (a unit that has its own plans, payment_terms.plans_own, keeps them).
"use strict";

const { wordPatterns } = require("../domain/searchText");

const { isManager } = require("../lib/authz");
const { normalizeArabicDigits } = require("../lib/listingText");
const crypto = require("crypto");
const Storage = require("../lib/supabase");
const Vis = require("../lib/visibility");

const STATUSES = ["launching", "selling", "sold_out"];
const KINDS = ["master_plan", "brochure", "layout", "video", "location", "website", "price_sheet", "other"];
const FREQUENCIES = ["monthly", "quarterly", "semi_annual", "annual"];
const MAINTENANCE_DUE = ["delivery", "installments", "contract"];
const MAX_MILESTONES = 4;
const MAX_FEES = 4;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FILE_TYPES = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx", "text/csv": "csv" };
// Browsers often send a sheet as octet-stream; its extension decides then.
const typeOf = (file) => FILE_TYPES[file?.mimetype] || { xlsx: "xlsx", csv: "csv" }[String(file?.originalname || "").split(".").pop().toLowerCase()];
const MAX_FILE_MB = 25;
const isId = (v) => UUID_RE.test(String(v || ""));
const text = (v, max) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
};
// Multi-line fields (notes, previous projects): lines stay lines; only spaces inside a line and runs of blank lines collapse.
const mtext = (v, max) => {
  const s = String(v ?? "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/[ \t\f\v]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return s ? s.slice(0, max) : null;
};
/** A number typed in a form (Arabic digits and thousands commas allowed); null when empty; NaN when not a number. */
function num(v) {
  const s = normalizeArabicDigits(String(v ?? "")).replace(/[,،\s]/g, "").replace(/٫/g, ".").replace(/%$/, "");
  if (s === "") return null;
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}
const bad = (field) => ({ error: "invalid", field });

/* ---------------------------------------------------------------------- */
/* Developers                                                              */
/* ---------------------------------------------------------------------- */

/** One page of developers with a name search: { items, total, page, pages }. 20 per page. */
async function listDevelopersPage(db, actor, { q = "", page = 1 } = {}) {
  const PER = 20;
  const term = String(q || "").trim().slice(0, 80);
  const words = term ? wordPatterns(term) : null;
  const p = Math.max(1, Math.floor(Number(page) || 1));
  const { rows } = await db.query(
    `SELECT d.*, (SELECT count(*)::int FROM projects p WHERE p.developer_id = d.id AND p.archived_at IS NULL) AS projects, count(*) OVER()::int AS total
     FROM developers d WHERE d.agency_id = $1 AND ($2::text[] IS NULL OR normalize_search(d.name) LIKE ALL($2::text[]) OR normalize_search(d.name_en) LIKE ALL($2::text[]))
     ORDER BY lower(d.name) LIMIT $3 OFFSET $4`,
    [actor.agency_id, words, PER, (p - 1) * PER]
  );
  const total = rows[0]?.total ?? 0;
  const items = rows.map((d) => (isManager(actor) ? d : publicDeveloper(d)));
  return { items, total, page: p, pages: Math.max(1, Math.ceil(total / PER)) };
}

async function listDevelopers(db, actor) {
  const { rows } = await db.query(
    `SELECT d.*, (SELECT count(*)::int FROM projects p WHERE p.developer_id = d.id AND p.archived_at IS NULL) AS projects
     FROM developers d WHERE d.agency_id = $1 ORDER BY lower(d.name)`,
    [actor.agency_id]
  );
  return rows.map((d) => (isManager(actor) ? d : publicDeveloper(d)));
}

/** What a broker (not a manager) may see of a developer: no sales contact, no notes. */
const PROFILE_FIELDS = ["about", "past_projects", "delivery_record", "usual_payment_terms", "warnings"];
const publicDeveloper = (d) => d && { id: d.id, agency_id: d.agency_id, name: d.name, name_en: d.name_en, projects: d.projects, ...Object.fromEntries(PROFILE_FIELDS.map((k) => [k, d[k] ?? null])) };

async function getDeveloper(db, actor, id) {
  if (!isId(id)) return null;
  const { rows } = await db.query("SELECT * FROM developers WHERE id = $1 AND agency_id = $2", [id, actor.agency_id]);
  if (!rows[0]) return null;
  return isManager(actor) ? rows[0] : publicDeveloper(rows[0]);
}

function developerFields(input) {
  const name = text(input.name, 120);
  if (!name) return bad("name");
  const phone = text(input.contact_phone, 30);
  if (phone && !/^[+\d\s()-]{6,30}$/.test(normalizeArabicDigits(phone))) return bad("contact_phone");
  return {
    fields: {
      name,
      name_en: text(input.name_en, 120),
      contact_name: text(input.contact_name, 120),
      contact_phone: phone ? normalizeArabicDigits(phone) : null,
      notes: mtext(input.notes, 4000),
      about: mtext(input.about, 2000),
      past_projects: mtext(input.past_projects, 2000),
      delivery_record: mtext(input.delivery_record, 2000),
      usual_payment_terms: mtext(input.usual_payment_terms, 2000),
      warnings: mtext(input.warnings, 2000)
    }
  };
}

/** Creates (no id) or updates a developer. { ok, developer } | { error: forbidden | invalid | duplicate | not_found } */
async function saveDeveloper(db, actor, input = {}) {
  if (!isManager(actor)) return { error: "forbidden" };
  const v = developerFields(input);
  if (v.error) return v;
  const f = v.fields;
  try {
    if (input.id) {
      if (!isId(input.id)) return { error: "not_found" };
      const { rows } = await db.query(
        `UPDATE developers SET name = $3, name_en = $4, contact_name = $5, contact_phone = $6, notes = $7,
           about = $8, past_projects = $9, delivery_record = $10, usual_payment_terms = $11, warnings = $12, updated_at = now()
         WHERE id = $1 AND agency_id = $2 RETURNING *`,
        [input.id, actor.agency_id, f.name, f.name_en, f.contact_name, f.contact_phone, f.notes, f.about, f.past_projects, f.delivery_record, f.usual_payment_terms, f.warnings]
      );
      return rows[0] ? { ok: true, developer: rows[0] } : { error: "not_found" };
    }
    const { rows } = await db.query(
      `INSERT INTO developers (agency_id, name, name_en, contact_name, contact_phone, notes, about, past_projects, delivery_record, usual_payment_terms, warnings)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
      [actor.agency_id, f.name, f.name_en, f.contact_name, f.contact_phone, f.notes, f.about, f.past_projects, f.delivery_record, f.usual_payment_terms, f.warnings]
    );
    return { ok: true, developer: rows[0] };
  } catch (e) {
    if (e.code === "23505") return { error: "duplicate", field: "name" };
    throw e;
  }
}

/** The agency's developer with that name (any case), created when missing (managers only). */
async function developerByName(db, actor, name) {
  const n = text(name, 120);
  if (!n) return null;
  const { rows } = await db.query("SELECT * FROM developers WHERE agency_id = $1 AND lower(btrim(name)) = lower($2)", [actor.agency_id, n]);
  if (rows[0]) return rows[0];
  const r = await saveDeveloper(db, actor, { name: n });
  if (!r.developer) return null;
  // A name the global directory has is linked to it (only the name is shared; the agency's row stays its own).
  const { rows: g } = await db.query("SELECT id FROM global_developers WHERE lower(btrim(name)) = lower($1)", [n]);
  if (g[0]) await db.query("UPDATE developers SET global_id = $2 WHERE id = $1", [r.developer.id, g[0].id]);
  return r.developer;
}

/** The agency's own developer row for a global developer: the one already linked or named the same, else a new private row. */
async function developerFromGlobal(db, actor, globalId) {
  if (!isId(globalId)) return null;
  const { rows: g } = await db.query("SELECT * FROM global_developers WHERE id = $1", [globalId]);
  if (!g[0]) return null;
  const { rows } = await db.query("SELECT * FROM developers WHERE agency_id = $1 AND (global_id = $2 OR lower(btrim(name)) = lower($3)) ORDER BY (global_id = $2) DESC NULLS LAST LIMIT 1", [actor.agency_id, g[0].id, g[0].name]);
  if (rows[0]) {
    if (!rows[0].global_id) await db.query("UPDATE developers SET global_id = $2 WHERE id = $1", [rows[0].id, g[0].id]);
    return rows[0];
  }
  const r = await saveDeveloper(db, actor, { name: g[0].name, name_en: g[0].name_en });
  if (!r.developer) return null;
  await db.query("UPDATE developers SET global_id = $2 WHERE id = $1", [r.developer.id, g[0].id]);
  return r.developer;
}

/* ---------------------------------------------------------------------- */
/* Projects and phases                                                     */
/* ---------------------------------------------------------------------- */

/** One page of projects with a name search (also matches the developer's name): { items, total, page, pages }. 20 per page. */
async function listProjectsPage(db, actor, { q = "", page = 1, archived = false, place = null, features = [], developer = null, bedrooms = null, maxPrice = null } = {}) {
  const PER = 20;
  const term = String(q || "").trim().slice(0, 80);
  const p = Math.max(1, Math.floor(Number(page) || 1));
  // Word-split normalized text search plus place, features, developer, bedrooms and price (services/projectRows.js filters).
  const extra = require("./projectRows").filters({ q: term, place, features, developer, bedrooms, maxPrice }, 5, { devAlias: "d" });
  const { rows } = await db.query(
    `SELECT p.id, p.name, p.name_en, p.status, p.district, p.city, p.delivery_year, p.delivery_quarter, p.prices_updated_at,
            p.archived_at, p.developer_id, d.name AS developer_name_ar, d.name_en AS developer_name_en,
            p.price_from, p.area_acres, p.down_pct_min, p.years_max, p.discount_pct, p.bedroom_options, p.property_types, p.feature_keys, p.delivery_raw, p.governorate, p.updated_at,
            (SELECT url FROM project_images i WHERE i.project_id = p.id AND i.role = 'shared' AND i.mime LIKE 'image/%' ORDER BY i.position, i.created_at LIMIT 1) AS cover_url,
            (SELECT count(*)::int FROM listings l WHERE ${Vis.units("l")} AND l.project_id = p.id AND l.status = 'active') AS units,
            (SELECT count(*)::int FROM project_plans pl WHERE pl.project_id = p.id) AS plans,
            (SELECT count(*)::int FROM project_offers o WHERE o.project_id = p.id) AS offers,
            count(*) OVER()::int AS total
     FROM projects p LEFT JOIN developers d ON d.id = p.developer_id
     WHERE p.agency_id = $1 AND (p.archived_at IS NOT NULL) = $2
       ${extra.where.map((w) => `AND ${w}`).join(" ")}
     ORDER BY lower(p.name) LIMIT $3 OFFSET $4`,
    [actor.agency_id, Boolean(archived), PER, (p - 1) * PER, ...extra.params]
  );
  const total = rows[0]?.total ?? 0;
  return { items: rows.map((r) => ({ ...r, offers_count: r.offers })), total, page: p, pages: Math.max(1, Math.ceil(total / PER)) };
}

async function listProjects(db, actor, { archived = false, developerId = null } = {}) {
  const { rows } = await db.query(
    `SELECT p.id, p.name, p.name_en, p.status, p.district, p.city, p.delivery_year, p.delivery_quarter, p.prices_updated_at,
            p.archived_at, p.developer_id, d.name AS developer_name_ar, d.name_en AS developer_name_en,
            (SELECT count(*)::int FROM listings l WHERE ${Vis.units("l")} AND l.project_id = p.id AND l.status = 'active') AS units,
            (SELECT count(*)::int FROM project_plans pl WHERE pl.project_id = p.id) AS plans
     FROM projects p LEFT JOIN developers d ON d.id = p.developer_id
     WHERE p.agency_id = $1 AND (p.archived_at IS NOT NULL) = $2 AND ($3::uuid IS NULL OR p.developer_id = $3)
     ORDER BY lower(p.name)`,
    [actor.agency_id, Boolean(archived), isId(developerId) ? developerId : null]
  );
  return rows;
}

function projectFields(input) {
  // Notes over the limit are refused, never cut: a cut would silently drop the newest lines.
  if (String(input.notes ?? "").replace(/\s+/g, " ").trim().length > 4000) return { error: "notes_too_long" };
  const name = text(input.name, 120);
  if (!name) return bad("name");
  const status = input.status || "selling";
  if (!STATUSES.includes(status)) return bad("status");
  const year = num(input.delivery_year);
  if (Number.isNaN(year) || (year !== null && (year < 2000 || year > 2100 || !Number.isInteger(year)))) return bad("delivery_year");
  const quarter = num(input.delivery_quarter);
  if (Number.isNaN(quarter) || (quarter !== null && ![1, 2, 3, 4].includes(quarter))) return bad("delivery_quarter");
  const maint = num(input.maintenance_pct);
  if (Number.isNaN(maint) || (maint !== null && maint > 30)) return bad("maintenance_pct");
  return {
    fields: {
      name,
      name_en: text(input.name_en, 120),
      status,
      district: text(input.district, 80),
      city: text(input.city, 80),
      delivery_year: year,
      delivery_quarter: year ? quarter : null,
      maintenance_pct: maint,
      notes: mtext(input.notes, 4000)
    }
  };
}

/** The developer a project form names: an id from the list, or a new name (created). */
async function resolveDeveloper(db, actor, input) {
  if (isId(input.developer_id)) {
    const d = await getDeveloper(db, actor, input.developer_id);
    return d ? { developer: d } : { error: "invalid", field: "developer_id" };
  }
  if (isId(input.developer_global_id)) {
    const d = await developerFromGlobal(db, actor, input.developer_global_id);
    return d ? { developer: d } : { error: "invalid", field: "developer_id" };
  }
  if (text(input.developer_name, 120)) return { developer: await developerByName(db, actor, input.developer_name) };
  return { developer: null };
}

/** Creates (no id) or updates a project. { ok, project } | { error: forbidden | invalid | duplicate | not_found } */
async function saveProject(db, actor, input = {}) {
  if (!isManager(actor)) return { error: "forbidden" };
  const v = projectFields(input);
  if (v.error) return v;
  // The project's agency-only map pin (its units inherit it); empty clears, a field left out keeps it.
  const pinGiven = input.pin !== undefined;
  const pin = pinGiven && String(input.pin).trim() ? require("./unitPrivacy").parsePin(input.pin) : null;
  if (pinGiven && String(input.pin).trim() && !pin) return { error: "invalid", field: "pin" };
  const dev = await resolveDeveloper(db, actor, input);
  if (dev.error) return dev;
  const f = v.fields;
  const savePin = async (row) => {
    if (!pinGiven) return row;
    const { rows } = await db.query("UPDATE projects SET lat = $3, lng = $4 WHERE id = $1 AND agency_id = $2 RETURNING *", [row.id, actor.agency_id, pin?.lat ?? null, pin?.lng ?? null]);
    return rows[0] || row;
  };
  // The rows part (place, features, numbers, the pasted message): checked first, saved after the project row exists.
  const ProjectRows = require("./projectRows");
  const rowsGiven = ["paste_text", "area_id", "compound", "feature", "features_other", "price_from", "area_acres", "down_pct_min", "years_max", "discount_pct", "delivery_raw", "bedrooms", "property_types"].some((k) => input[k] !== undefined);
  if (rowsGiven) {
    const c = ProjectRows.columns(input);
    if (c.error) return c;
  }
  const withRows = async (r) => {
    if (!r.project) return r;
    // Keep notes-derived offers in step immediately so catalogue budget/bedroom filters never see stale or missing offers.
    await require("./projectOffers").syncProject(db, actor.agency_id, r.project);
    if (!rowsGiven) return r;
    const a = await ProjectRows.apply(db, actor, r.project.id, input);
    if (a.error) return a;
    const { rows } = await db.query("SELECT * FROM projects WHERE id = $1", [r.project.id]);
    return { ...r, project: rows[0] || r.project };
  };
  const devName = dev.developer ? dev.developer.name : null;
  const params = [f.name, f.name_en, f.status, f.district, f.city, f.delivery_year, f.delivery_quarter, f.maintenance_pct, f.notes, dev.developer?.id || null, devName];
  try {
    if (input.id) {
      if (!isId(input.id)) return { error: "not_found" };
      const { rows } = await db.query(
        `UPDATE projects SET name = $3, name_en = $4, status = $5, district = CASE WHEN $14 THEN district ELSE $6 END, city = CASE WHEN $14 THEN city ELSE $7 END, delivery_year = $8, delivery_quarter = $9,
                maintenance_pct = $10, notes = $11, developer_id = $12, developer_name = $13, updated_at = now()
         WHERE id = $1 AND agency_id = $2 RETURNING *`,
        // The app sends the place as area_id only: a typed district/city stays when the request names neither.
        [input.id, actor.agency_id, ...params, input.district === undefined && input.city === undefined]
      );
      if (!rows[0]) return { error: "not_found" };
      await syncUnits(db, rows[0].id);
      return withRows({ ok: true, project: await savePin(rows[0]) });
    }
    const { rows } = await db.query(
      `INSERT INTO projects (agency_id, name, name_en, status, district, city, delivery_year, delivery_quarter, maintenance_pct, notes, developer_id, developer_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
      [actor.agency_id, ...params]
    );
    return withRows({ ok: true, project: await savePin(rows[0]) });
  } catch (e) {
    if (e.code === "23505") return { error: "duplicate", field: "name" };
    throw e;
  }
}

/** Archive (hidden from the list, units untouched) or restore. */
async function archiveProject(db, actor, id, archived = true) {
  if (!isManager(actor)) return { error: "forbidden" };
  if (!isId(id)) return { error: "not_found" };
  const { rowCount } = await db.query(
    "UPDATE projects SET archived_at = CASE WHEN $3 THEN now() ELSE NULL END, updated_at = now() WHERE id = $1 AND agency_id = $2",
    [id, actor.agency_id, Boolean(archived)]
  );
  return rowCount ? { ok: true } : { error: "not_found" };
}

/** A manager's answer to a question about the project's notes, saved as a dated line (the notes stay the one source). */
async function addClarification(db, actor, id, input = {}) {
  const { line, answer } = input;
  if (!isManager(actor)) return { error: "forbidden" };
  if (!isId(id)) return { error: "not_found" };
  const a = String(answer || "").trim();
  if (!a) return { error: "empty" };
  const day = new Date(Date.now() + 2 * 3600 * 1000).toISOString().slice(0, 10);
  const entry = require("../domain/projectClarify").answerLine(day, line, a);
  const { rowCount } = await db.query(
    "UPDATE projects SET notes = concat_ws(E'\\n', NULLIF(notes, ''), $3::text), updated_at = now() WHERE id = $1 AND agency_id = $2 AND char_length(concat_ws(E'\\n', NULLIF(notes, ''), $3::text)) <= 4000",
    [id, actor.agency_id, entry]
  );
  if (rowCount) return { ok: true };
  const { rows } = await db.query("SELECT 1 FROM projects WHERE id = $1 AND agency_id = $2", [id, actor.agency_id]);
  return rows.length ? { error: "notes_full" } : { error: "not_found" };
}

async function projectRow(db, actor, id) {
  if (!isId(id)) return null;
  const { rows } = await db.query("SELECT * FROM projects WHERE id = $1 AND agency_id = $2", [id, actor.agency_id]);
  return rows[0] || null;
}

/**
 * One project with its developer, phases, plans, materials and units. Brokers get no developer contact; they see the
 * project's notes (what the assistant knows, so nothing secret goes there: commission terms are separate, managers only)
 * and the internal links too (marked), which clients never do.
 */
async function getProject(db, actor, id) {
  const project = await projectRow(db, actor, id);
  if (!project) return null;
  const [developer, phases, plans, materials, units, facts] = await Promise.all([
    project.developer_id ? getDeveloper(db, actor, project.developer_id) : null,
    db.query("SELECT * FROM project_phases WHERE project_id = $1 ORDER BY created_at", [id]).then((r) => r.rows),
    db.query("SELECT * FROM project_plans WHERE project_id = $1 ORDER BY position, created_at", [id]).then((r) => r.rows),
    db.query("SELECT * FROM project_materials WHERE project_id = $1 ORDER BY created_at", [id]).then((r) => r.rows),
    db
      .query(
        `SELECT id, code, property_type, area_value, bedrooms, price_value, status, phase_id, developer_unit_code, inventory_type, details, feature_keys
         FROM listings WHERE ${Vis.units("listings")} AND project_id = $1 AND agency_id = $2 ORDER BY status, code LIMIT 200`,
        [id, actor.agency_id]
      )
      .then((r) => r.rows),
    db.query("SELECT key, label_ar, label_en, value FROM project_facts WHERE project_id = $1 ORDER BY created_at", [id]).then((r) => r.rows)
  ]);
  return { project, developer, phases, plans, materials, units, facts };
}

/**
 * A unit with what it inherits for delivery, [phase, project], for lib/financials.planDeliveryMonths when the unit has
 * no date of its own.
 */
async function withDelivery(db, listing) {
  if (!listing?.project_id) return listing;
  const { rows } = await db.query(
    `SELECT p.delivery_year, p.delivery_quarter, h.delivery_year AS phase_year, h.delivery_quarter AS phase_quarter
     FROM projects p LEFT JOIN project_phases h ON h.id = $3 AND h.project_id = p.id WHERE p.id = $1 AND p.agency_id = $2`,
    [listing.project_id, listing.agency_id, listing.phase_id || null]
  );
  const r = rows[0];
  if (!r) return listing;
  return { ...listing, delivery_fallback: [{ delivery_year: r.phase_year, delivery_quarter: r.phase_quarter }, { delivery_year: r.delivery_year, delivery_quarter: r.delivery_quarter }] };
}

/**
 * The project's units a client may be shown: active, in EGP (an EGP price page never mixes a USD/EUR unit in), no row cap
 * (getProject stops at 200 for the project page). Sold and archived units are left out.
 */
async function availableUnits(db, actor, projectId, { anyCurrency = false } = {}) {
  if (!isId(projectId)) return [];
  const { rows } = await db.query(
    `SELECT id, code, title, property_type, listing_type, area_value, bedrooms, price_value, status, phase_id, developer_unit_code, inventory_type, details, feature_keys,
            delivery_year, delivery_quarter, delivery_month, is_ready
     FROM listings WHERE ${Vis.units("listings")} AND project_id = $1 AND agency_id = $2 AND status = 'active' AND ($3 OR coalesce(details->>'currency', 'EGP') = 'EGP')
     ORDER BY code LIMIT 5000`,
    [projectId, actor.agency_id, anyCurrency]
  );
  return rows;
}

async function savePhase(db, actor, projectId, input = {}) {
  if (!isManager(actor)) return { error: "forbidden" };
  const project = await projectRow(db, actor, projectId);
  if (!project) return { error: "not_found" };
  const name = text(input.name, 80);
  if (!name) return bad("phase_name");
  const status = input.status || "selling";
  if (!STATUSES.includes(status)) return bad("phase_status");
  const year = num(input.delivery_year);
  if (Number.isNaN(year) || (year !== null && (year < 2000 || year > 2100 || !Number.isInteger(year)))) return bad("phase_delivery_year");
  const quarter = num(input.delivery_quarter);
  if (Number.isNaN(quarter) || (quarter !== null && ![1, 2, 3, 4].includes(quarter))) return bad("phase_delivery_quarter");
  try {
    if (input.id) {
      if (!isId(input.id)) return { error: "not_found" };
      const { rows } = await db.query(
        `UPDATE project_phases SET name = $3, status = $4, delivery_year = $5, delivery_quarter = $6
         WHERE id = $1 AND project_id = $2 RETURNING *`,
        [input.id, project.id, name, status, year, year ? quarter : null]
      );
      return rows[0] ? { ok: true, phase: rows[0] } : { error: "not_found" };
    }
    const { rows } = await db.query(
      `INSERT INTO project_phases (agency_id, project_id, name, status, delivery_year, delivery_quarter) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [actor.agency_id, project.id, name, status, year, year ? quarter : null]
    );
    return { ok: true, phase: rows[0] };
  } catch (e) {
    if (e.code === "23505") return { error: "duplicate", field: "phase_name" };
    throw e;
  }
}

/** Deletes a phase: its own plans go with it, its units stay in the project. */
async function deletePhase(db, actor, projectId, phaseId) {
  if (!isManager(actor)) return { error: "forbidden" };
  const project = await projectRow(db, actor, projectId);
  if (!project || !isId(phaseId)) return { error: "not_found" };
  const { rowCount } = await db.query("DELETE FROM project_phases WHERE id = $1 AND project_id = $2", [phaseId, project.id]);
  if (rowCount) await syncUnits(db, project.id);
  return rowCount ? { ok: true } : { error: "not_found" };
}

/* ---------------------------------------------------------------------- */
/* Payment plans                                                           */
/* ---------------------------------------------------------------------- */

/**
 * Validates a plan form. Milestones and fees come as parallel arrays (milestone_pct[], milestone_months[],
 * milestone_label[]; fee_label[], fee_amount[]); empty rows are skipped. Anything not stated stays blank.
 */
function planFields(input) {
  const name = text(input.name, 80);
  if (!name) return bad("plan_name");
  const dp = num(input.down_payment_pct);
  if (dp === null || Number.isNaN(dp) || dp > 100) return bad("down_payment_pct");
  const years = num(input.years) ?? 0;
  if (Number.isNaN(years) || years > 20) return bad("years");
  const frequency = input.frequency || "quarterly";
  if (!FREQUENCIES.includes(frequency)) return bad("frequency");
  const discount = num(input.discount_pct) ?? 0;
  if (Number.isNaN(discount) || discount > 100) return bad("discount_pct");
  const maint = num(input.maintenance_pct);
  if (Number.isNaN(maint) || (maint !== null && maint > 30)) return bad("maintenance_pct");
  const maintDue = maint === null ? null : input.maintenance_due || "delivery";
  if (maintDue && !MAINTENANCE_DUE.includes(maintDue)) return bad("maintenance_due");
  const splits = num(input.maintenance_splits);
  if (Number.isNaN(splits) || (splits !== null && (splits < 1 || splits > 12 || !Number.isInteger(splits)))) return bad("maintenance_splits");

  const list = (k) => [].concat(input[k] ?? []);
  const milestones = [];
  const mp = list("milestone_pct");
  const mm = list("milestone_months");
  const ml = list("milestone_label");
  for (let i = 0; i < mp.length; i++) {
    const pct = num(mp[i]);
    // A row with only a label is a half-filled row, not a blank one: say so instead of dropping it.
    if (pct === null) {
      if (text(ml[i], 60)) return bad("milestones");
      continue;
    }
    const months = num(mm[i]) ?? 0;
    if (Number.isNaN(pct) || pct <= 0 || pct > 100 || Number.isNaN(months) || months > 240) return bad("milestones");
    milestones.push({ pct, due_after_months: Math.round(months), label: text(ml[i], 60) });
  }
  if (milestones.length > MAX_MILESTONES) return bad("milestones");
  if (dp + milestones.reduce((s, m) => s + m.pct, 0) > 100) return bad("milestones");

  const fees = [];
  const fl = list("fee_label");
  const fa = list("fee_amount");
  for (let i = 0; i < Math.max(fl.length, fa.length); i++) {
    const label = text(fl[i], 60);
    const amount = num(fa[i]);
    if (!label && amount === null) continue;
    if (!label || amount === null || Number.isNaN(amount) || amount <= 0 || amount > 1e9) return bad("extra_fees");
    fees.push({ label, amount: Math.round(amount) });
  }
  if (fees.length > MAX_FEES) return bad("extra_fees");

  return {
    fields: {
      name,
      down_payment_pct: dp,
      years,
      frequency,
      discount_pct: discount,
      milestones,
      maintenance_pct: maint,
      maintenance_due: maintDue,
      maintenance_splits: maint === null ? null : splits,
      extra_fees: fees
    }
  };
}

async function savePlan(db, actor, projectId, input = {}) {
  if (!isManager(actor)) return { error: "forbidden" };
  const project = await projectRow(db, actor, projectId);
  if (!project) return { error: "not_found" };
  const v = planFields(input);
  if (v.error) return v;
  let phaseId = null;
  if (input.phase_id) {
    const { rows } = isId(input.phase_id) ? await db.query("SELECT id FROM project_phases WHERE id = $1 AND project_id = $2", [input.phase_id, project.id]) : { rows: [] };
    if (!rows[0]) return bad("phase_id");
    phaseId = rows[0].id;
  }
  const f = v.fields;
  const params = [phaseId, f.name, f.down_payment_pct, f.years, f.frequency, f.discount_pct, JSON.stringify(f.milestones), f.maintenance_pct, f.maintenance_due, f.maintenance_splits, JSON.stringify(f.extra_fees)];
  let plan;
  if (input.id) {
    if (!isId(input.id)) return { error: "not_found" };
    const { rows } = await db.query(
      `UPDATE project_plans SET phase_id = $3, name = $4, down_payment_pct = $5, years = $6, frequency = $7, discount_pct = $8,
              milestones = $9::jsonb, maintenance_pct = $10, maintenance_due = $11, maintenance_splits = $12, extra_fees = $13::jsonb, updated_at = now()
       WHERE id = $1 AND project_id = $2 RETURNING *`,
      [input.id, project.id, ...params]
    );
    plan = rows[0];
    if (!plan) return { error: "not_found" };
  } else {
    const { rows } = await db.query(
      `INSERT INTO project_plans (agency_id, project_id, phase_id, name, down_payment_pct, years, frequency, discount_pct, milestones,
                                  maintenance_pct, maintenance_due, maintenance_splits, extra_fees, position)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13::jsonb,
               (SELECT COALESCE(max(position), -1) + 1 FROM project_plans WHERE project_id = $2)) RETURNING *`,
      [actor.agency_id, project.id, ...params]
    );
    plan = rows[0];
  }
  // Step 2: a plan outside the project's rules is an exception (broker sees it; a manager approves it later).
  // An approved plan stays approved unless its terms change.
  const { checkPlan } = require("./planRules");
  const verdict = checkPlan(project.plan_rules || {}, plan);
  const status = verdict.exception ? (plan.exception_status === "approved" ? "approved" : "needs_approval") : "none";
  if (status !== plan.exception_status) {
    const { rows } = await db.query("UPDATE project_plans SET exception_status = $2 WHERE id = $1 RETURNING *", [plan.id, status]);
    plan = rows[0] || plan;
  }
  await syncUnits(db, project.id);
  return { ok: true, plan };
}

async function approvePlan(db, actor, projectId, planId) {
  if (!isManager(actor)) return { error: "forbidden" };
  const project = await projectRow(db, actor, projectId);
  if (!project || !isId(planId)) return { error: "not_found" };
  const { rowCount } = await db.query(
    "UPDATE project_plans SET exception_status = 'approved', updated_at = now() WHERE id = $1 AND project_id = $2 AND agency_id = $3 AND exception_status IN ('needs_approval', 'approved')",
    [planId, project.id, actor.agency_id]
  );
  if (!rowCount) return { error: "not_found" };
  await syncUnits(db, project.id);
  return { ok: true };
}

async function deletePlan(db, actor, projectId, planId) {
  if (!isManager(actor)) return { error: "forbidden" };
  const project = await projectRow(db, actor, projectId);
  if (!project || !isId(planId)) return { error: "not_found" };
  const { rowCount } = await db.query("DELETE FROM project_plans WHERE id = $1 AND project_id = $2", [planId, project.id]);
  if (rowCount) await syncUnits(db, project.id);
  return rowCount ? { ok: true } : { error: "not_found" };
}

/** A project plan as a unit's payment_terms plan (the shape lib/financials.js and the bot read). */
function unitPlan(p, project) {
  const maint = p.maintenance_pct ?? project.maintenance_pct;
  return {
    plan_id: `project:${p.id}`,
    source: "project",
    name: p.name,
    down_payment_pct: Number(p.down_payment_pct),
    years: Number(p.years),
    frequency: p.frequency,
    discount_pct: Number(p.discount_pct),
    milestones: p.milestones || [],
    maintenance_pct: maint === null || maint === undefined ? null : Number(maint),
    ...(p.maintenance_due ? { maintenance_due: p.maintenance_due } : {}),
    ...(p.maintenance_splits ? { maintenance_splits: Number(p.maintenance_splits) } : {}),
    extra_fees: p.extra_fees || []
  };
}

/**
 * Keeps the project's units in step with its plans: a unit gets the project-wide plans plus its phase's plans.
 * Units with their own plans (payment_terms.plans_own) are left alone. Returns the number of units updated.
 */
async function syncUnits(db, projectId) {
  const { rows: pr } = await db.query("SELECT * FROM projects WHERE id = $1", [projectId]);
  const project = pr[0];
  if (!project) return 0;
  const { rows: plans } = await db.query("SELECT * FROM project_plans WHERE project_id = $1 ORDER BY position, created_at", [projectId]);
  const { rows: units } = await db.query(
    "SELECT id, phase_id, payment_terms FROM listings WHERE " + Vis.units("listings") + " AND project_id = $1 AND NOT COALESCE((payment_terms->>'plans_own')::boolean, false)",
    [projectId]
  );
  let n = 0;
  for (const u of units) {
    const mine = plans.filter((p) => p.exception_status !== "needs_approval" && (!p.phase_id || p.phase_id === u.phase_id)).map((p) => unitPlan(p, project));
    const current = (u.payment_terms?.plans || []).filter((p) => p.source !== "project");
    const next = [...mine, ...current];
    if (JSON.stringify(next) === JSON.stringify(u.payment_terms?.plans || [])) continue;
    await db.query(
      "UPDATE listings SET payment_terms = jsonb_set(COALESCE(payment_terms, '{}'::jsonb), '{plans}', $2::jsonb), version = version + 1, updated_at = now() WHERE id = $1",
      [u.id, JSON.stringify(next)]
    );
    n++;
  }
  return n;
}

/**
 * Links units (by code) to a project, or a phase of it; the project's plans follow (C1).
 * { ok, linked, missing: [codes] } | { error }
 */
async function linkUnits(db, actor, projectId, { codes = [], phaseId = null } = {}) {
  if (!isManager(actor)) return { error: "forbidden" };
  const project = await projectRow(db, actor, projectId);
  if (!project) return { error: "not_found" };
  let phase = null;
  if (phaseId) {
    const { rows } = isId(phaseId) ? await db.query("SELECT id FROM project_phases WHERE id = $1 AND project_id = $2", [phaseId, project.id]) : { rows: [] };
    if (!rows[0]) return bad("phase_id");
    phase = rows[0].id;
  }
  const wanted = [...new Set([].concat(codes).flatMap((c) => String(c || "").split(/[\s,،]+/)).map((c) => normalizeArabicDigits(c).replace(/^#/, "").toUpperCase()).filter(Boolean))].slice(0, 200);
  if (!wanted.length) return bad("codes");
  let rows;
  try {
    ({ rows } = await db.query(
      `UPDATE listings SET project_id = $3, phase_id = $4, version = version + 1, updated_at = now()
       WHERE agency_id = $1 AND code_norm = ANY($2::text[]) RETURNING code_norm`,
      [actor.agency_id, wanted, project.id, phase]
    ));
  } catch (e) {
    // Two units with one developer unit code can't share a project (C3: the developer's code decides).
    if (e.code === "23505") return bad("duplicate_code");
    throw e;
  }
  await syncUnits(db, project.id);
  const found = new Set(rows.map((r) => r.code_norm));
  return { ok: true, linked: rows.length, missing: wanted.filter((c) => !found.has(c)) };
}

/** Takes a unit out of its project; the project's plans are removed from it (its own plans stay). */
async function unlinkUnit(db, actor, projectId, listingId) {
  if (!isManager(actor)) return { error: "forbidden" };
  const project = await projectRow(db, actor, projectId);
  if (!project || !isId(listingId)) return { error: "not_found" };
  const { rows } = await db.query(
    `UPDATE listings SET project_id = NULL, phase_id = NULL, version = version + 1, updated_at = now(),
            payment_terms = jsonb_set(COALESCE(payment_terms, '{}'::jsonb), '{plans}',
              COALESCE((SELECT jsonb_agg(p) FROM jsonb_array_elements(COALESCE(payment_terms->'plans', '[]'::jsonb)) p WHERE p->>'source' IS DISTINCT FROM 'project'), '[]'::jsonb))
     WHERE id = $1 AND agency_id = $2 AND project_id = $3 RETURNING id`,
    [listingId, actor.agency_id, project.id]
  );
  return rows[0] ? { ok: true } : { error: "not_found" };
}

/* ---------------------------------------------------------------------- */
/* Materials                                                               */
/* ---------------------------------------------------------------------- */

function materialFields(input) {
  const label = text(input.label, 80);
  if (!label) return bad("label");
  const kind = input.kind || "other";
  if (!KINDS.includes(kind)) return bad("kind");
  const raw = String(input.url || "").trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    return bad("url");
  }
  if (!["http:", "https:"].includes(url.protocol) || raw.length > 1000) return bad("url");
  // A price sheet is never shown to clients.
  const clientVisible = kind === "price_sheet" ? false : input.client_visible === true || input.client_visible === "1" || input.client_visible === "on";
  return { fields: { label, kind, url: url.toString(), unit_type: text(input.unit_type, 60), client_visible: clientVisible } };
}

async function saveMaterial(db, actor, projectId, input = {}) {
  if (!isManager(actor)) return { error: "forbidden" };
  const project = await projectRow(db, actor, projectId);
  if (!project) return { error: "not_found" };
  const v = materialFields(input);
  if (v.error) return v;
  const f = v.fields;
  if (input.id) {
    if (!isId(input.id)) return { error: "not_found" };
    const { rows } = await db.query(
      `UPDATE project_materials SET label = $3, kind = $4, url = $5, unit_type = $6, client_visible = $7,
              checked_at = CASE WHEN url = $5 THEN checked_at END, check_status = CASE WHEN url = $5 THEN check_status END,
              broken_since = CASE WHEN url = $5 THEN broken_since END
       WHERE id = $1 AND project_id = $2 RETURNING *`,
      [input.id, project.id, f.label, f.kind, f.url, f.unit_type, f.client_visible]
    );
    return rows[0] ? { ok: true, material: rows[0] } : { error: "not_found" };
  }
  const { rows } = await db.query(
    `INSERT INTO project_materials (agency_id, project_id, label, kind, url, unit_type, client_visible) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [actor.agency_id, project.id, f.label, f.kind, f.url, f.unit_type, f.client_visible]
  );
  return { ok: true, material: rows[0] };
}

async function setMaterialVisibility(db, actor, projectId, materialId, visible) {
  if (!isManager(actor)) return { error: "forbidden" };
  const project = await projectRow(db, actor, projectId);
  if (!project || !isId(materialId)) return { error: "not_found" };
  const { rows: was } = await db.query("SELECT kind, url, storage_path FROM project_materials WHERE id = $1 AND project_id = $2", [materialId, project.id]);
  if (!was[0]) return { error: "not_found" };
  const show = Boolean(visible) && was[0].kind !== "price_sheet";
  // An uploaded file follows the switch: internal files sit in the private bucket when there is one.
  const old = was[0].storage_path;
  const moved = old ? await Storage.copyForPrivacy(old, !show) : null;
  if (old && !moved && show) return { error: "upload_failed" };
  const { rows } = await db.query(
    "UPDATE project_materials SET client_visible = $3, url = COALESCE($4, url), storage_path = COALESCE($4, storage_path) WHERE id = $1 AND project_id = $2 RETURNING *",
    [materialId, project.id, show, moved && moved !== old ? moved : null]
  );
  if (rows[0] && moved && moved !== old) await Storage.deleteStorageFiles([old]);
  return rows[0] ? { ok: true, material: rows[0] } : { error: "not_found" };
}

/**
 * F20: keeps an uploaded PDF or image (brochure, layout, plans file...) in storage as a material. The path has a
 * random part, so only someone given the link can open it; internal files are never listed to clients.
 * @param {{ buffer, mimetype, originalname, size }} file
 */
async function uploadMaterial(db, actor, projectId, file, input = {}) {
  if (!isManager(actor)) return { error: "forbidden" };
  const project = await projectRow(db, actor, projectId);
  if (!project) return { error: "not_found" };
  const ext = typeOf(file);
  if (!file?.buffer?.length || !ext) return bad("file");
  if (file.buffer.length > MAX_FILE_MB * 1024 * 1024) return bad("file");
  const name = String(file.originalname || "").replace(/\.[^.]+$/, "");
  const label = text(input.label, 80) || text(name, 80) || "file";
  const kind = KINDS.includes(input.kind) && input.kind !== "price_sheet" ? input.kind : ext === "pdf" ? "brochure" : "other";
  const safe = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "file";
  const path = `${actor.agency_id}/projects/${project.id}/${crypto.randomBytes(12).toString("hex")}-${safe}.${ext}`;
  const mime = Object.keys(FILE_TYPES).find((k) => FILE_TYPES[k] === ext);
  const clientVisible = input.client_visible === true || input.client_visible === "1" || input.client_visible === "on";
  const url = await Storage.uploadProjectFile(actor.agency_id, path, file.buffer, mime, { internal: !clientVisible });
  if (!url) return { error: "upload_failed" };
  const { rows } = await db.query(
    `INSERT INTO project_materials (agency_id, project_id, label, kind, url, unit_type, client_visible, storage_path, file_bytes, check_status, checked_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'ok', now()) RETURNING *`,
    [actor.agency_id, project.id, label, kind, url, text(input.unit_type, 60), clientVisible, url, file.buffer.length]
  );
  return { ok: true, material: rows[0] };
}

async function deleteMaterial(db, actor, projectId, materialId) {
  if (!isManager(actor)) return { error: "forbidden" };
  const project = await projectRow(db, actor, projectId);
  if (!project || !isId(materialId)) return { error: "not_found" };
  const { rows } = await db.query("DELETE FROM project_materials WHERE id = $1 AND project_id = $2 RETURNING storage_path", [materialId, project.id]);
  if (!rows[0]) return { error: "not_found" };
  if (rows[0].storage_path) await Storage.deleteStorageFiles([rows[0].storage_path]);
  return { ok: true };
}

/** The materials a client may see for a unit's project (C7 builds on this): never internal links. */
async function clientMaterials(db, listing) {
  if (!listing?.project_id) return [];
  const { rows } = await db.query(
    "SELECT kind, label, url, unit_type FROM project_materials WHERE project_id = $1 AND agency_id = $2 AND client_visible AND kind <> 'price_sheet' AND check_status IS DISTINCT FROM 'broken' ORDER BY created_at",
    [listing.project_id, listing.agency_id]
  );
  return rows.map((r) => ({ ...r, url: Storage.photoUrl(r.url) }));
}

/** A unit's project with its developer name and every material (for the broker: internal ones marked). */
async function projectForUnit(db, listing) {
  if (!listing?.project_id) return null;
  const { rows } = await db.query(
    `SELECT p.id, p.name, p.name_en, p.status, p.prices_updated_at, p.delivery_year, p.delivery_quarter, p.delivery_raw, p.highlights, d.name AS developer_name FROM projects p LEFT JOIN developers d ON d.id = p.developer_id
     WHERE p.id = $1 AND p.agency_id = $2`,
    [listing.project_id, listing.agency_id]
  );
  if (!rows[0]) return null;
  const { rows: materials } = await db.query("SELECT kind, label, url, client_visible, check_status FROM project_materials WHERE project_id = $1 ORDER BY created_at", [rows[0].id]);
  return { ...rows[0], materials: materials.map((m) => ({ ...m, url: Storage.photoUrl(m.url) })) };
}

/* ---------------------------------------------------------------------- */
/* Weekly link check                                                       */
/* ---------------------------------------------------------------------- */

const CHECK_EVERY_MS = 7 * 24 * 3600 * 1000;
const CHECK_BATCH = 25;
const CHECK_TIMEOUT_MS = 8000;

/** true when the link opens (HTTP status below 400; a server that refuses HEAD gets a GET). Never a private address. */
async function linkOpens(url, { fetchImpl = fetch, safe = require("../lib/flyerAssets").validateSafeUrl } = {}) {
  if (!(await safe(url))) return false;
  const attempt = async (method) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), CHECK_TIMEOUT_MS);
    try {
      const res = await fetchImpl(url, { method, redirect: "manual", signal: ctl.signal, headers: method === "GET" ? { Range: "bytes=0-0" } : {} });
      return res.status;
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    let status = await attempt("HEAD");
    if (status === 405 || status === 403 || status === 501) status = await attempt("GET");
    return status < 400;
  } catch {
    return false;
  }
}

/**
 * Checks the links not checked for a week (a batch per run). A link that just broke alerts the agency's managers once.
 * @returns {{ checked, broken }}
 */
async function checkLinks(pool, { now = new Date(), opens = linkOpens, notify = null } = {}) {
  const { rows } = await pool.query(
    `SELECT m.*, p.name AS project_name FROM project_materials m JOIN projects p ON p.id = m.project_id
     WHERE m.storage_path IS NULL AND (m.checked_at IS NULL OR m.checked_at < $1) ORDER BY m.checked_at NULLS FIRST LIMIT $2`,
    [new Date(now.getTime() - CHECK_EVERY_MS).toISOString(), CHECK_BATCH]
  );
  let broken = 0;
  const Notifications = require("../lib/notifications");
  const alert = notify || ((m) => alertBroken(pool, Notifications, m, now));
  for (const m of rows) {
    const ok = await opens(m.url);
    const { rows: upd } = await pool.query(
      `UPDATE project_materials SET checked_at = $2, check_status = $3,
              broken_since = CASE WHEN $3 = 'ok' THEN NULL ELSE COALESCE(broken_since, $2) END
       WHERE id = $1 RETURNING broken_since`,
      [m.id, now.toISOString(), ok ? "ok" : "broken"]
    );
    if (!ok) {
      broken++;
      if (m.check_status !== "broken" && upd[0]) await alert(m);
    }
  }
  return { checked: rows.length, broken };
}

async function alertBroken(pool, Notifications, m, now) {
  for (const b of await Notifications.managersOf(pool, m.agency_id)) {
    const en = b.preferred_lang === "en";
    await Notifications.notifyBroker(pool, b, {
      kind: "manager_alert",
      dedupeKey: `material_broken:${m.id}:${now.toISOString().slice(0, 10)}`,
      title: en ? `🔗 A project link stopped opening: ${m.project_name}` : `🔗 لينك في مشروع ${m.project_name} مبقاش بيفتح`,
      body: `${m.label}: ${m.url}`,
      url: `/app/catalogue/projects/${m.project_id}`,
      now
    });
  }
}

const linkCheckJob = () => ({
  name: "catalogue_links",
  everyMs: 60 * 60 * 1000,
  run: async ({ pool, now }) => ({ counts: await checkLinks(pool, { now }) })
});

module.exports = {
  addClarification,
  STATUSES,
  KINDS,
  MAX_FILE_MB,
  FREQUENCIES,
  MAINTENANCE_DUE,
  num,
  listDevelopers,
  listDevelopersPage,
  listProjectsPage,
  getDeveloper,
  saveDeveloper,
  developerByName,
  listProjects,
  saveProject,
  archiveProject,
  getProject,
  availableUnits,
  withDelivery,
  savePhase,
  deletePhase,
  planFields,
  savePlan,
  approvePlan,
  deletePlan,
  unitPlan,
  syncUnits,
  linkUnits,
  unlinkUnit,
  saveMaterial,
  uploadMaterial,
  setMaterialVisibility,
  deleteMaterial,
  clientMaterials,
  projectForUnit,
  linkOpens,
  checkLinks,
  linkCheckJob
};
