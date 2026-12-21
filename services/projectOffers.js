// services/projectOffers.js — A project's offers (area, price, down payment, installment) as rows (project_offers), read from the
// project's notes whenever the notes change. Ask reads these rows, so every filter is exact and fast for 300+ projects.
// The notes stay the text a broker edits; nothing here writes to units.
"use strict";

const crypto = require("crypto");
const ProjectNotes = require("../domain/projectNotes");
const { withTransaction } = require("../lib/db");

const hashOf = (notes) => crypto.createHash("md5").update(`v3:${String(notes || "")}`).digest("hex");
const n = (v) => (v == null ? null : Number(v));

async function runSyncProject(client, agencyId, project) {
  // The row lock makes a second search wait; it then sees the fresh hash instead of inserting the same offers again.
  const { rows: [now] } = await client.query("SELECT notes, offers_hash FROM projects WHERE id = $1 AND agency_id = $2 FOR UPDATE", [project.id, agencyId]);
  if (!now) return false;
  const hash = hashOf(now.notes);
  if (now.offers_hash === hash) return false;
  const units = ProjectNotes.parseUnits(now.notes);
  await client.query("DELETE FROM project_offers WHERE project_id = $1 AND agency_id = $2 AND source = 'notes'", [project.id, agencyId]);
  for (const u of units) {
    await client.query(
      `INSERT INTO project_offers (agency_id, project_id, area, floor, bedrooms, price, down, monthly, monthly_est, years, property_type, raw, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'notes')`,
      [agencyId, project.id, u.area, u.floor, u.bedrooms, u.price, u.down, u.monthly, u.monthly_est, u.years, u.property_type || null, u.raw]
    );
  }
  await client.query("UPDATE projects SET offers_hash = $3 WHERE id = $1 AND agency_id = $2", [project.id, agencyId, hash]);
  return true;
}

/** Syncs one project's notes into project_offers (source='notes') atomically if its notes hash changed. */
async function syncProject(db, agencyId, project) {
  if (project.offers_hash === hashOf(project.notes)) return false;
  return typeof db.connect === "function"
    ? withTransaction(db, (client) => runSyncProject(client, agencyId, project))
    : runSyncProject(db, agencyId, project);
}

/** Reads the notes of the agency's active projects whose rows are out of date (new notes, or never read) into project_offers. */
async function sync(pool, agencyId) {
  const { rows } = await pool.query("SELECT id, notes, offers_hash FROM projects WHERE agency_id = $1 AND archived_at IS NULL", [agencyId]);
  let changed = 0;
  for (const p of rows) {
    if (await syncProject(pool, agencyId, p)) changed++;
  }
  return changed;
}

/** The agency's active projects that have offers: [{ project, units: [{ area, floor, bedrooms, price, down, monthly, monthly_est, years, raw }] }]. */
async function projectsWithOffers(pool, agencyId) {
  await sync(pool, agencyId);
  const { rows: projects } = await pool.query(
    "SELECT id, name, name_en, developer_name, district, city, status, delivery_year, notes, updated_at FROM projects WHERE agency_id = $1 AND archived_at IS NULL",
    [agencyId]
  );
  const { rows: offers } = await pool.query("SELECT * FROM project_offers WHERE agency_id = $1 ORDER BY price, id", [agencyId]);
  const byProject = new Map();
  for (const o of offers) {
    if (!byProject.has(o.project_id)) byProject.set(o.project_id, []);
    byProject.get(o.project_id).push({
      area: n(o.area),
      floor: o.floor,
      bedrooms: n(o.bedrooms),
      price: n(o.price),
      down: n(o.down),
      monthly: n(o.monthly),
      monthly_est: n(o.monthly_est),
      years: n(o.years),
      property_type: o.property_type || null,
      raw: o.raw
    });
  }
  return projects.map((p) => ({ project: p, units: byProject.get(p.id) || [] })).filter((x) => x.units.length);
}

module.exports = { sync, syncProject, projectsWithOffers, hashOf };
