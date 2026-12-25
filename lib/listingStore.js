// lib/listingStore.js — Listing reads by code and the single write path for edits (optimistic locking)
"use strict";
const { roomsOf, roomsSql } = require("../domain/fieldRules");

const L = require("./listing");
const T = require("./text");
const Authz = require("./authz");
const { normalizeCode } = require("../domain/searchQuery");
const Dup = require("../domain/unitDuplicate");
const UnitCode = require("../domain/unitCode");
const Vis = require("../lib/visibility");
const { photoUrl, thumbUrl } = require("./supabase");

/** One listing of the agency by its code (or developer code), case- and digit-folded (code_norm index). */
async function findByCode(db, agencyId, code, { forUpdate = false } = {}) {
  const norm = normalizeCode(code);
  if (!norm) return null;
  const { rows } = await db.query(
    `SELECT * FROM listings
     WHERE ${Vis.units("listings")} AND agency_id = $1 AND (code_norm = $2 OR upper(developer_unit_code) = $2)
     ORDER BY (code_norm = $2) DESC
     LIMIT 1 ${forUpdate ? "FOR UPDATE" : ""}`,
    [agencyId, norm]
  );
  return rows[0] || null;
}

// Columns an insert writes, in order (values come from a reviewed listing).
const INSERT_COLUMNS = [...L.LISTING_COLUMNS, "location_keywords", "feature_keys", "features_other", "payment_terms", "inventory_type", "is_primary_developer", "details", "place_id", "compound_state", "area_id", "subzone_id"];

/**
 * createListing: the one insert path (WhatsApp drafts, the web form, imports). Insert-only:
 * a stated code that exists (23505 on the case/digit-folded code_norm) returns { conflict, code }
 * and nothing is written; a generated code that collides is regenerated (savepoint per attempt).
 * Must run inside a transaction. Sets confirmed_at; status active.
 * @param {Object} db - a client inside a transaction
 * @param {Object} broker - the owner of the new unit
 * @param {Object} opts - { fields (composed + evaluated listing), code (stated) | null, lang }
 * @returns {Promise<{ listing } | { conflict: true, code } | { limit: { used, limit, plan } } | { owner_required: true } | { owner_name_required: true }>}
 */
async function createListing(db, broker, { fields, code = null, lang = "ar", batch = null, shared = null, ccRowId = null }) {
  // The agency owner can switch brokers' adding off: every entry path checks first, and this is the last line.
  // `shared` (see batchContext) is for a bulk import: rights and the unit cap are checked once for the whole run and the
  // auto code comes from a local counter. Without it every call checks for itself, as before.
  if (!(shared ? shared.mayWrite : await require("../services/unitRights").mayWrite(db, broker))) return { forbidden: true };
  // One listing per pending call row: the row lock makes a second save wait, then reopen the first listing.
  if (ccRowId && /^[0-9a-f-]{36}$/i.test(String(ccRowId))) {
    const { rows: [done] } = await db.query(
      // Any state of the row's unit counts (vis:all): a second save must never create another one.
      `SELECT l.code FROM cold_call_rows r JOIN listings l ON ${Vis.allUnits()} AND l.id = r.collected_listing_id AND l.agency_id = r.agency_id
        WHERE r.id = $1 AND r.agency_id = $2 FOR UPDATE OF r`,
      [ccRowId, broker.agency_id]
    );
    if (done) return { rowCollected: done.code };
  }
  // The compound is matched to the approved list on every entry path (details after the name move to the notes).
  const f = await require("../services/compoundResolve").normalize(db, fields || {}, { brokerId: broker.id, batch });
  // The plan's unit cap: available units only; { limit } says how many the plan holds and which plan it is.
  if (shared) {
    if (shared.left <= 0) return { limit: { used: shared.used, limit: shared.limit, plan: shared.plan } };
  } else {
    const cap = await require("../services/billing").unitCapacity(db, broker.agency_id);
    if (!cap.ok) return { limit: { used: cap.used, limit: cap.limit, plan: cap.plan } };
  }
  // Every unit has an owner: the owner's phone is required (the name is optional; the phone matches an existing owner first).
  // A developer catalogue unit (price sheet) has no owner to ask: its sheet rarely carries a phone.
  const catalogueUnit = f.details?.catalogue === true;
  if (!catalogueUnit && !require("../domain/phone").normalizePhone(f.details?.owner_phone)) return { owner_required: true };
  // The owner's name is asked for with the phone (the web form may use the phone as the name when the broker says so).
  if (!catalogueUnit && !String(f.details?.owner_name || "").trim()) return { owner_name_required: true };
  const explicit = Boolean(code);
  const priceDisplay = f.price_value
    ? T.formatAbbreviatedPrice(f.price_value, f.details?.currency || "EGP", lang, f.listing_type || "sale")
    : null;
  const values = {
    ...f,
    title: f.title || null,
    is_primary_developer: f.market === "primary",
    details: JSON.stringify(f.details || {}),
    payment_terms: JSON.stringify(f.payment_terms || {})
  };

  let created = null;
  for (let attempt = 0; attempt < 4 && !created; attempt++) {
    const unitCode = explicit ? L.generateListingCode(code, f.property_type).code : shared?.codes ? await shared.codes.next(f.property_type) : await nextUnitCode(db, broker.agency_id, f.property_type);
    await db.query("SAVEPOINT listing_insert");
    try {
      const cols = ["agency_id", "broker_id", "code", "price_display", "status", "confirmed_at", ...INSERT_COLUMNS];
      const params = [broker.agency_id, broker.id, unitCode, priceDisplay, "active", new Date().toISOString(), ...INSERT_COLUMNS.map((c) => values[c] ?? null)];
      const { rows } = await db.query(
        `INSERT INTO listings (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING *`,
        params
      );
      await db.query("RELEASE SAVEPOINT listing_insert");
      created = rows[0];
    } catch (err) {
      await db.query("ROLLBACK TO SAVEPOINT listing_insert");
      if (err.code !== "23505") throw err;
      if (explicit) return { conflict: true, code: unitCode };
    }
  }
  if (!created) throw new Error("Could not allocate a unique listing code");
  if (shared) {
    shared.left--;
    shared.used++;
  }
  // After the savepoint is released: an owner-sync error now reaches the log as itself (it used to show as "savepoint does not exist").
  await require("../services/unitOwners").syncFromListing(db, broker, created, { ccRowId });
  return { listing: created };
}

/**
 * The agency's next auto code (NH-V12): bumps the running number under the agency row's lock, so two units saved at
 * once get different numbers. The prefix comes from the agency's name the first time. A number a broker already
 * typed by hand is skipped.
 */
async function nextUnitCode(db, agencyId, propertyType) {
  const { rows: a } = await db.query("SELECT name, code_prefix FROM agencies WHERE id = $1", [agencyId]);
  const initial = a[0]?.code_prefix || UnitCode.prefixFrom(a[0]?.name);
  for (let i = 0; i < 50; i++) {
    const { rows } = await db.query(
      `UPDATE agencies SET code_prefix = COALESCE(code_prefix, $2),
              unit_code_seq = GREATEST(unit_code_seq, COALESCE((SELECT max(substring(l.code from '[0-9]+$')::int) FROM listings l
                                WHERE l.agency_id = $1 AND l.code ~ ('^' || COALESCE(code_prefix, $2) || '-[A-Z][0-9]{1,6}$') /* vis:exempt */), 0)) + 1
        WHERE id = $1 RETURNING code_prefix, unit_code_seq`,
      [agencyId, initial]
    );
    const code = UnitCode.format(rows[0].code_prefix, propertyType, rows[0].unit_code_seq);
    const { rows: taken } = await db.query("SELECT 1 FROM listings WHERE agency_id = $1 AND code_norm = upper(btrim($2)) /* vis:exempt */", [agencyId, code]);
    if (!taken.length) return code;
  }
  throw new Error("Could not allocate a unit code");
}

/**
 * Shared state for a bulk import (createListing's `shared`): rights and the unit cap are read once, and the cap is counted
 * in memory ({ left, used }) while the run adds units one after the other.
 */
async function batchContext(db, broker) {
  const mayWrite = await require("../services/unitRights").mayWrite(db, broker);
  const cap = await require("../services/billing").unitCapacity(db, broker.agency_id, { adding: 0 });
  return { mayWrite, left: Math.max(0, cap.limit - cap.used), used: cap.used, limit: cap.limit, plan: cap.plan, codes: null };
}

/**
 * The agency's auto codes for one transaction: the running number is taken on the first use (same statement as
 * nextUnitCode, under the agency row's lock) and counted up locally, so a bulk import does not scan the agency's listings
 * for every unit. finish() stores the last number used. A number somebody typed by hand is still skipped: the insert's
 * unique code retries.
 * @returns {{ next(propertyType): Promise<string>, finish(): Promise<void> }}
 */
function codeSequence(db, agencyId) {
  let st = null;
  return {
    async next(propertyType) {
      if (!st) {
        const { rows: a } = await db.query("SELECT name, code_prefix FROM agencies WHERE id = $1", [agencyId]);
        const initial = a[0]?.code_prefix || UnitCode.prefixFrom(a[0]?.name);
        const { rows } = await db.query(
          `UPDATE agencies SET code_prefix = COALESCE(code_prefix, $2),
                  unit_code_seq = GREATEST(unit_code_seq, COALESCE((SELECT max(substring(l.code from '[0-9]+$')::int) FROM listings l
                                    WHERE l.agency_id = $1 AND l.code ~ ('^' || COALESCE(code_prefix, $2) || '-[A-Z][0-9]{1,6}$') /* vis:exempt */), 0)) + 1
            WHERE id = $1 RETURNING code_prefix, unit_code_seq`,
          [agencyId, initial]
        );
        st = { prefix: rows[0].code_prefix, first: Number(rows[0].unit_code_seq), seq: Number(rows[0].unit_code_seq) };
      }
      return UnitCode.format(st.prefix, propertyType, st.seq++);
    },
    async finish() {
      if (st && st.seq - 1 > st.first) await db.query("UPDATE agencies SET unit_code_seq = GREATEST(unit_code_seq, $2) WHERE id = $1", [agencyId, st.seq - 1]);
    }
  };
}

/** Appends photos (storage URLs) to a listing after its last position; returns the new rows. */
async function addPhotos(db, listing, urls = []) {
  if (!urls.length) return [];
  const { rows } = await db.query("SELECT coalesce(max(position), -1) AS last FROM listing_images WHERE listing_id = $1", [listing.id]);
  const out = [];
  let pos = Number(rows[0].last) + 1;
  for (const url of urls) {
    const { rows: ins } = await db.query(
      `INSERT INTO listing_images (listing_id, agency_id, position, url, role) VALUES ($1, $2, $3, $4, NULL) RETURNING *`,
      [listing.id, listing.agency_id, pos++, url]
    );
    out.push(ins[0]);
  }
  return out;
}

/** Removes photos of a listing by id (agency-scoped); returns their URLs for storage cleanup after commit. */
// Photos a client may see: everything but documents (contracts, IDs).
const SHOWABLE = "(role IS NULL OR role NOT IN ('document', 'unrelated'))";

/** A unit's photos in their curated order (hero first), up to `limit`. */
async function photosOf(db, listing, { limit = 10 } = {}) {
  const { rows } = await db.query(
    `SELECT url FROM listing_images WHERE listing_id = $1 AND agency_id = $2 AND ${SHOWABLE} AND url <> ''
      ORDER BY (position = $3) DESC, position, id LIMIT $4`,
    [listing.id, listing.agency_id, Number(listing.hero_position) || 0, limit]
  );
  return rows.map((r) => photoUrl(r.url));
}

/** The cover photo of each unit (hero, else the first): Map listing id → { url, thumb }. */
async function coverImages(db, agencyId, listings = []) {
  const ids = listings.map((l) => l.id).filter(Boolean);
  if (!ids.length) return new Map();
  const { rows } = await db.query(
    `SELECT DISTINCT ON (i.listing_id) i.listing_id, i.url
       FROM listing_images i JOIN listings l ON l.id = i.listing_id AND l.agency_id = i.agency_id
      WHERE ${Vis.units("l")} AND i.agency_id = $1 AND i.listing_id = ANY($2::uuid[]) AND (i.role IS NULL OR i.role NOT IN ('document', 'unrelated', 'layout')) AND i.url <> ''
      ORDER BY i.listing_id, (i.position = coalesce(l.hero_position, 0)) DESC, i.position, i.id`,
    [agencyId, ids]
  );
  return new Map(rows.map((r) => [r.listing_id, { url: photoUrl(r.url), thumb: thumbUrl(r.url) }]));
}

/** The cover photo of each unit: Map listing id → url. */
async function coverPhotos(db, agencyId, listings = []) {
  const m = await coverImages(db, agencyId, listings);
  return new Map([...m].map(([id, c]) => [id, c.url]));
}

async function removePhotos(db, listing, imageIds = []) {
  if (!imageIds.length) return [];
  const { rows } = await db.query(
    "DELETE FROM listing_images WHERE listing_id = $1 AND agency_id = $2 AND id = ANY($3::uuid[]) RETURNING url",
    [listing.id, listing.agency_id, imageIds]
  );
  return rows.map((r) => r.url);
}

/**
 * P3: the broker's own photo order (image ids, first is the cover). Photos not listed keep their order after them.
 * Marks the unit's order as manual.
 */
async function reorderPhotos(db, listing, imageIds = [], { force = false } = {}) {
  const { rows } = await db.query("SELECT id FROM listing_images WHERE listing_id = $1 AND agency_id = $2 ORDER BY position, id", [listing.id, listing.agency_id]);
  const known = rows.map((r) => r.id);
  const wanted = [...new Set(imageIds)].filter((id) => known.includes(id));
  const order = [...wanted, ...known.filter((id) => !wanted.includes(id))];
  if (!force && order.join() === known.join()) return false;
  if (!order.length) return false;
  // Positions are unique per unit: move them out of the way first.
  await db.query("UPDATE listing_images SET position = -1 - position WHERE listing_id = $1", [listing.id]);
  for (let i = 0; i < order.length; i++) await db.query("UPDATE listing_images SET position = $2 WHERE id = $1", [order[i], i]);
  await db.query(
    `UPDATE listings SET hero_position = 0, details = details || jsonb_build_object('photo_order', 'manual', 'image_order', $2::jsonb), flyer_cache = '{}'::jsonb, updated_at = now() WHERE id = $1`,
    [listing.id, JSON.stringify(order)]
  );
  return true;
}

// Columns a patch may write.
const PATCH_COLUMNS = [...L.LISTING_COLUMNS, "code", "status", "location_keywords", "feature_keys", "features_other", "payment_terms", "details", "price_display", "inventory_type", "portal_listing_no", "deleted_at", "place_id", "compound_state", "area_id", "subzone_id"];

/**
 * applyListingPatch: the one write path for edits and quick updates.
 * - authorization (lib/authz.js) under the row lock
 * - optimistic lock: expectedVersion must match listings.version, else { conflict: true }
 * - confirmed_at = now (the broker just vouched for the unit), flyer cache cleared, version + 1
 * @param {Object} db - a client inside a transaction, or the pool
 * @param {Object} broker
 * @param {Object} opts - { listing (row), patch: column → value, expectedVersion, priceSource (listing_prices.source) }
 * @returns {Promise<{ listing } | { conflict: true } | { forbidden: true }>}
 */
async function applyListingPatch(db, broker, opts) {
  if (!Authz.canEdit(broker, opts.listing)) return { forbidden: true };
  return writeListingPatch(db, broker, opts);
}

async function writeListingPatch(db, broker, { listing, patch, expectedVersion = null, priceSource = "edit", syncOwner = true }) {
  if (!(await require("../services/unitRights").mayWrite(db, broker))) return { forbidden: true, writesOff: true };
  const version = expectedVersion ?? listing.version;
  let values = { ...patch };
  // A changed compound is matched to the approved list again.
  // A place picked on a unit with no compound also goes through the resolver (a phase brings its compound).
  const placePicked = ("area_id" in values || "subzone_id" in values) && !values.compound && !listing.compound;
  if ("compound" in values || "compound_en" in values || placePicked) {
    values = await require("../services/compoundResolve").normalize(db, { ...values, details: values.details || listing.details }, { brokerId: broker.id });
    if (!("details" in patch) && values.details === listing.details) delete values.details;
  } else if ("area_id" in values || "subzone_id" in values) {
    // An area picked without touching the compound: kept only when it is on the approved list and the sub-zone sits under it.
    const areas = await require("../services/areas").approvedAreas(db);
    const area_id = "area_id" in values ? values.area_id : listing.area_id;
    const ok = (!area_id && !values.subzone_id) || (areas.some((a) => a.id === area_id) && require("../domain/areas").checkLocation({ area_id, subzone_id: values.subzone_id || null }, { kind: "unit", areas }).ok);
    if (!ok) {
      delete values.area_id;
      delete values.subzone_id;
    }
  }
  // A unit brought back from "deleted" (restore) or changed from it has no deletion any more.
  if (values.status && values.status !== "deleted") values.deleted_at = null;
  if ("price_value" in values && values.price_value) {
    values.price_display = T.formatAbbreviatedPrice(
      values.price_value,
      (values.details || listing.details)?.currency || "EGP",
      broker.preferred_lang || "ar",
      values.listing_type || listing.listing_type || "sale"
    );
  }
  const cols = Object.keys(values).filter((c) => PATCH_COLUMNS.includes(c));
  const params = [listing.id, broker.agency_id, version];
  const sets = cols.map((c) => {
    const v = c === "details" || c === "payment_terms" ? JSON.stringify(values[c] ?? {}) : values[c];
    params.push(v);
    return `${c} = $${params.length}`;
  });
  const { rows } = await db.query(
    `UPDATE listings SET ${[...sets, "version = version + 1", "confirmed_at = NOW()", "flyer_cache = '{}'::jsonb", "updated_at = NOW()"].join(", ")}
     WHERE id = $1 AND agency_id = $2 AND version = $3
     RETURNING *`,
    params
  );
  if (rows[0] && "price_value" in values) await notePriceChange(db, broker, listing, rows[0], priceSource);
  if (rows[0] && syncOwner && "details" in values) await require("../services/unitOwners").syncFromListing(db, broker, rows[0]);
  return rows[0] ? { listing: rows[0] } : { conflict: true };
}

async function editColleagueUnit(pool, actor, listing, { price, description, status, version } = {}) {
  const expectedVersion = Number(version);
  if (!["number", "string"].includes(typeof version) || !String(version).trim() || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) return { error: "invalid_version" };
  const patch = {};
  if (price !== undefined) {
    if (!["number", "string"].includes(typeof price) || !String(price).trim() || !Number.isSafeInteger(Number(price)) || Number(price) <= 0) return { error: "invalid_price" };
    patch.price_value = Number(price);
  }
  if (status !== undefined) {
    if (!["active", "sold", "archived"].includes(status)) return { error: "invalid_status" };
    patch.status = status;
  }
  if (description !== undefined && (typeof description !== "string" || description.trim().length > 600)) return { error: "invalid_description" };
  if (!Object.keys(patch).length && description === undefined) return { error: "no_changes" };

  const workspace = await require("./workspace").stateOf(pool, actor.agency_id, { role: actor.role });
  const broker = { ...actor, workspace };
  return require("./db").withTransaction(pool, async (db) => {
    const { rows } = await db.query(
      `SELECT * FROM listings WHERE ${Vis.units("listings")} AND id = $1 AND agency_id = $2 FOR UPDATE`,
      [listing.id, broker.agency_id]
    );
    const current = rows[0];
    if (!Authz.canEditSharedUnit(broker, current)) return { forbidden: true };
    if (description !== undefined) patch.details = { ...current.details, clean_summary: description.trim() || null };
    return writeListingPatch(db, broker, { listing: current, patch, expectedVersion, syncOwner: false });
  });
}

/** A changed price joins the unit's price history (C2, listing_prices); the first change also keeps the old price. */
async function notePriceChange(db, broker, before, after, source = "edit") {
  const from = Number(before.price_value) || null;
  const to = Number(after.price_value) || null;
  if (!to || from === to) return;
  const { rows } = await db.query("SELECT 1 FROM listing_prices WHERE listing_id = $1 LIMIT 1", [after.id]);
  if (!rows.length && from) {
    await db.query("INSERT INTO listing_prices (agency_id, listing_id, price, source, changed_at) VALUES ($1, $2, $3, 'edit', $4)", [after.agency_id, after.id, from, before.confirmed_at || before.created_at || new Date()]);
  }
  // The trigger on listings (migration 137) already recorded this change as source 'edit'; tag that row with the writer instead of adding a second one.
  const tagged = await db.query(
    "UPDATE listing_prices SET source = $3, changed_by = $4 WHERE id = (SELECT id FROM listing_prices WHERE listing_id = $1 AND price = $2 AND source = 'edit' AND changed_by IS NULL AND sheet_id IS NULL AND changed_at > now() - interval '30 seconds' ORDER BY id DESC LIMIT 1)",
    [after.id, Math.round(to), source, broker.id || null]
  );
  if (!tagged.rowCount) await db.query("INSERT INTO listing_prices (agency_id, listing_id, price, source, changed_by) VALUES ($1, $2, $3, $4, $5)", [after.agency_id, after.id, Math.round(to), source, broker.id || null]);
}

/**
 * An active unit of the agency that looks like this one (P13, domain/unitDuplicate.js): its code, or null.
 * SQL narrows by bedrooms, area and price; the shared rule decides.
 */
async function findDuplicate(db, agencyId, l, { excludeId = null } = {}) {
  // A unit saved with an area only is matched on the area's name (services/compoundResolve.js writes it as the district).
  if (l.area_id && !l.compound && !l.district) {
    const placed = await require("../services/compoundResolve").resolve(db, l).catch(() => null);
    if (placed?.district) l = { ...l, district: placed.district };
  }
  if (!Dup.comparable(l)) return null;
  // A compound typed in one language matches the same compound stored in the other: both of its names are compared.
  if (l.compound && !l.compound_en) {
    const named = await require("../services/compoundResolve").resolve(db, { compound: l.compound }).catch(() => null);
    l = withBothNames(l, named);
  }
  const { rows } = await db.query(
    `SELECT id, code, compound, compound_en, district, city, location, listing_type, bedrooms, property_type, area_value, price_value
       FROM listings
      WHERE ${Vis.units("listings")} AND agency_id = $1 AND status = 'active' AND id IS DISTINCT FROM $5::uuid
        AND coalesce(details->>'catalogue', '') <> 'true'
        AND coalesce(bedrooms, -1) = coalesce($2::int, -1)
        AND area_value BETWEEN $3::numeric * 0.9 AND $3::numeric * 1.1
        AND price_value BETWEEN $4::numeric * 0.9 AND $4::numeric * 1.1
      ORDER BY confirmed_at DESC NULLS LAST, created_at DESC LIMIT 50`,
    [agencyId, l.bedrooms ?? null, l.area_value, l.price_value, excludeId]
  );
  return rows.find((r) => Dup.sameUnit(l, r))?.code || null;
}

/** The unit with both names of its compound when the resolver knows them (see findDuplicate). */
function withBothNames(l, named) {
  if (named && !named.compound_state && (named.compound_en || named.compound)) return { ...l, compound: named.compound || l.compound, compound_en: named.compound_en || l.compound_en };
  return l;
}

/**
 * The agency's active comparable units, read once, for a plan of many rows. Same answer as findDuplicate per row: the same
 * filter, the same order and the same 50 closest candidates, then Dup.sameUnit. find(l, named?) returns a code or null;
 * `named` is a compound resolve result the caller already holds (used like findDuplicate's own resolve).
 */
async function duplicateIndex(db, agencyId) {
  const { rows } = await db.query(
    `SELECT id, code, compound, compound_en, district, city, location, listing_type, bedrooms, property_type, area_value, price_value
       FROM listings
      WHERE ${Vis.units("listings")} AND agency_id = $1 AND status = 'active'
        AND coalesce(details->>'catalogue', '') <> 'true' AND area_value > 0 AND price_value > 0
      ORDER BY confirmed_at DESC NULLS LAST, created_at DESC`,
    [agencyId]
  );
  const byBeds = new Map();
  for (const r of rows) {
    const k = roomsOf(r) ?? -1;
    if (!byBeds.has(k)) byBeds.set(k, []);
    byBeds.get(k).push(r);
  }
  return {
    size: rows.length,
    find(l, named = null) {
      if (!Dup.comparable(l)) return null;
      if (l.compound && !l.compound_en) l = withBothNames(l, named);
      const a = Number(l.area_value);
      const p = Number(l.price_value);
      const close = (byBeds.get(roomsOf(l) ?? -1) || []).filter((r) => Number(r.area_value) >= a * 0.9 && Number(r.area_value) <= a * 1.1 && Number(r.price_value) >= p * 0.9 && Number(r.price_value) <= p * 1.1);
      return close.slice(0, 50).find((r) => Dup.sameUnit(l, r))?.code || null;
    }
  };
}

/**
 * C3: the agency's catalogue unit or model that a broker's own listing looks like (a soft note on the review; never a
 * block): { code, dev_code, model, project } or null. Catalogue units are not checked against themselves.
 */
async function findCatalogueMatch(db, agencyId, l, { excludeId = null } = {}) {
  if (!Dup.comparable(l) || l.details?.catalogue) return null;
  const { rows } = await db.query(
    `SELECT l.id, l.code, l.developer_unit_code, l.inventory_type, l.compound, l.compound_en, l.compound_key, l.property_type,
            l.bedrooms, l.area_value, l.price_value, l.details, p.name AS project_name
       FROM listings l LEFT JOIN projects p ON p.id = l.project_id
      WHERE ${Vis.units("l")} AND l.agency_id = $1 AND l.status = 'active' AND l.id IS DISTINCT FROM $3::uuid
        AND l.details->>'catalogue' = 'true'
        AND l.price_value BETWEEN $2::numeric / 1.35 AND $2::numeric * 1.1
      ORDER BY l.inventory_type = 'developer_model', l.updated_at DESC LIMIT 100`,
    [agencyId, l.price_value, excludeId]
  );
  const keyed = { ...l, compound_key: l.compound_key || null };
  const hit = rows.find((r) => Dup.catalogueMatch(keyed, r));
  return hit ? { code: hit.code, dev_code: hit.developer_unit_code || null, model: hit.inventory_type === "developer_model", project: hit.project_name || hit.compound } : null;
}

module.exports = {
  SHOWABLE,
  findCatalogueMatch,
  photosOf,
  coverImages, coverPhotos, findByCode, findDuplicate, duplicateIndex, batchContext, codeSequence, createListing, nextUnitCode, addPhotos, removePhotos, reorderPhotos, applyListingPatch, editColleagueUnit, INSERT_COLUMNS, PATCH_COLUMNS };
