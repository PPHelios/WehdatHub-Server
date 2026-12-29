// services/ownerConfirm.js — "Ask the owner": a 14-day private link to a unit's owner. "Still available" refreshes the
// unit's confirmation at once; a new price, sold, rented or paused waits for someone in the agency to approve it.
"use strict";

const crypto = require("crypto");
const Authz = require("../lib/authz");
const Vis = require("../lib/visibility");
const Links = require("../lib/links");
const Phone = require("../domain/phone");
const Store = require("../lib/listingStore");
const Privacy = require("./unitPrivacy");
const Owners = require("./unitOwners");
const Notifications = require("../lib/notifications");
const Swallow = require("../lib/swallow");

const LINK_DAYS = 14;
const DUE_DAYS = 21;
const ANSWERS = ["available", "price", "sold", "rented", "paused"];
const ANSWER_WORDS = {
  available: ["لسه متاحة", "Still available"],
  price: ["السعر اتغير", "The price changed"],
  sold: ["اتباعت", "Sold"],
  rented: ["اتأجرت", "Rented"],
  paused: ["وقفت العرض", "Paused"]
};

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const isDeveloperUnit = (l) => l.inventory_type === "developer_model" || Boolean(l.is_primary_developer);

/** May this person ask this unit's owner (and approve the answer)? They edit the unit and see the owner's number. */
async function mayAsk(pool, broker, listing) {
  if (!listing || listing.status === "deleted" || isDeveloperUnit(listing) || !Authz.canEdit(broker, listing)) return false;
  if (Authz.isDataEntry(broker) && (listing.is_private === true || !(await Owners.dataEntryOwnersOn(pool, broker.agency_id)))) return false;
  return !(await Privacy.forBroker(pool, broker, listing)).hidden;
}

/** A new link (the unit's older ones stop working), with the WhatsApp message to the owner when a number is known. */
async function create(pool, broker, listing, { showPrice = false } = {}) {
  if (listing.status !== "active" || !(await mayAsk(pool, broker, listing))) return { error: "not_allowed" };
  const { rows: [agency] } = await pool.query("SELECT slug, name FROM agencies WHERE id = $1", [broker.agency_id]);
  const token = crypto.randomBytes(16).toString("base64url");
  await pool.query("UPDATE owner_confirm_links SET revoked_at = NOW() WHERE agency_id = $1 AND listing_id = $2 AND revoked_at IS NULL AND decided_at IS NULL", [broker.agency_id, listing.id]);
  await pool.query(
    `INSERT INTO owner_confirm_links (token_hash, agency_id, listing_id, created_by, show_price, expires_at)
     VALUES ($1, $2, $3, $4, $5, NOW() + make_interval(days => $6))`,
    [sha256(token), broker.agency_id, listing.id, broker.id, Boolean(showPrice), LINK_DAYS]
  );
  const url = Links.ownerConfirmUrl(agency.slug, token);
  const text = `مع حضرتك ${broker.name || agency.name} من ${agency.name}. ممكن تأكد لنا حالة وحدتك ${listing.code}؟\n${url}`;
  const phone = Phone.normalizePhone((await Privacy.forBroker(pool, broker, listing)).listing.details?.owner_phone);
  return { ok: true, token, url, text, whatsapp: `https://wa.me/${phone || ""}?text=${encodeURIComponent(text)}` };
}

/** The live link behind a public URL with its unit and agency, or null. */
async function resolve(pool, slug, token) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(String(token))) return null;
  const { rows } = await pool.query(
    `SELECT c.*, a.name AS agency_name, a.slug AS agency_slug, a.logo_url AS agency_logo_url FROM owner_confirm_links c JOIN agencies a ON a.id = c.agency_id
      WHERE c.token_hash = $1 AND a.slug = $2 AND c.revoked_at IS NULL AND c.expires_at > NOW()`,
    [sha256(token), String(slug).toLowerCase()]
  );
  const link = rows[0];
  if (!link) return null;
  const { rows: [listing] } = await pool.query("SELECT * FROM listings WHERE " + Vis.allUnits() + " AND id = $1 AND agency_id = $2", [link.listing_id, link.agency_id]);
  // An answered link keeps showing its thanks; an open one dies with the unit.
  if (!listing || (!link.answered_at && listing.status !== "active")) return null;
  return { link, listing };
}

async function tell(pool, listing, key, title) {
  const { rows: [broker] } = await pool.query("SELECT * FROM brokers WHERE id = $1 AND agency_id = $2 AND is_active", [listing.broker_id, listing.agency_id]);
  if (!broker) return;
  await Notifications.notifyBroker(pool, broker, { kind: "follow_up", dedupeKey: key, title, url: `/app/units/${encodeURIComponent(listing.code)}` }).catch(Swallow.logged(pool, "ownerConfirm.notify", null));
}

/** The owner's answer. It may be changed until the agency decides; "still available" is final. */
async function answer(pool, resolved, choice, newPrice) {
  const { link, listing } = resolved;
  const price = choice === "price" ? Math.round(Number(String(newPrice || "").replace(/[,\s]/g, ""))) : null;
  if (!ANSWERS.includes(choice) || (choice === "price" && !(Number.isSafeInteger(price) && price > 0))) return { error: "invalid" };
  const saved = await pool.query(
    `UPDATE owner_confirm_links SET answer = $2, new_price = $3, answered_at = NOW(), unit_version = $4,
            decision = $5, decided_at = CASE WHEN $5::text IS NULL THEN NULL ELSE NOW() END
      WHERE id = $1 AND decided_at IS NULL AND (answer IS DISTINCT FROM $2 OR new_price IS DISTINCT FROM $3)`,
    [link.id, choice, price, listing.version, choice === "available" ? "approved" : null]
  );
  if (!saved.rowCount) return { ok: true };
  if (choice === "available") await pool.query("UPDATE listings SET confirmed_at = NOW(), updated_at = NOW() WHERE id = $1 AND agency_id = $2 AND status = 'active'", [listing.id, listing.agency_id]);
  await tell(pool, listing, `owner_answer:${link.id}:${choice}:${price || ""}`, `${listing.code}: المالك رد — ${ANSWER_WORDS[choice][0]}${price ? ` (${price.toLocaleString("en-US")})` : ""}`);
  return { ok: true };
}

/** The answer waiting for approval on a unit, or null. */
async function pendingFor(pool, listing) {
  const { rows } = await pool.query(
    "SELECT id, answer, new_price, answered_at FROM owner_confirm_links WHERE agency_id = $1 AND listing_id = $2 AND answered_at IS NOT NULL AND decided_at IS NULL AND revoked_at IS NULL ORDER BY answered_at DESC LIMIT 1",
    [listing.agency_id, listing.id]
  );
  return rows[0] || null;
}

/** Approves (the unit changes) or refuses a waiting answer. Refused as "stale" when the unit was edited after the answer. */
async function decide(pool, broker, listing, id, approve) {
  if (!/^\d{1,12}$/.test(String(id)) || !(await mayAsk(pool, broker, listing))) return { error: "not_allowed" };
  const { rows: [link] } = await pool.query(
    "SELECT * FROM owner_confirm_links WHERE id = $1 AND agency_id = $2 AND listing_id = $3 AND answered_at IS NOT NULL AND decided_at IS NULL AND revoked_at IS NULL",
    [id, broker.agency_id, listing.id]
  );
  if (!link) return { error: "not_found" };
  if (approve) {
    const patch = link.answer === "price" ? { price_value: Number(link.new_price) } : { status: link.answer === "paused" ? "archived" : "sold" };
    const out = await Store.applyListingPatch(pool, broker, { listing, patch, expectedVersion: link.unit_version });
    if (out.conflict) return { error: "stale" };
    if (out.forbidden) return { error: "not_allowed" };
  }
  await pool.query("UPDATE owner_confirm_links SET decision = $2, decided_by = $3, decided_at = NOW() WHERE id = $1 AND decided_at IS NULL", [link.id, approve ? "approved" : "refused", broker.id]);
  if (listing.broker_id !== broker.id) await tell(pool, listing, `owner_decided:${link.id}`, `${listing.code}: ${approve ? "اتأكد" : "اترفض"} رد المالك — ${ANSWER_WORDS[link.answer][0]}`);
  return { ok: true };
}

/** The broker spoke to the owner and the unit is still available. Any open link closes; other changes are a normal edit. */
async function confirmByPhone(pool, broker, listing) {
  if (listing.status !== "active" || !(await mayAsk(pool, broker, listing))) return { error: "not_allowed" };
  await pool.query("UPDATE listings SET confirmed_at = NOW(), updated_at = NOW() WHERE id = $1 AND agency_id = $2 AND status = 'active'", [listing.id, broker.agency_id]);
  await pool.query("UPDATE owner_confirm_links SET revoked_at = NOW() WHERE agency_id = $1 AND listing_id = $2 AND revoked_at IS NULL AND decided_at IS NULL", [broker.agency_id, listing.id]);
  return { ok: true };
}

/** SQL: this unit `u` is on the "to confirm" list (an open owner link, or not confirmed for a while). `days` is the placeholder that holds DUE_DAYS. */
const dueSql = (days) => `u.inventory_type IS DISTINCT FROM 'developer_model' AND u.is_primary_developer IS NOT TRUE
        AND (COALESCE(u.confirmed_at, u.created_at) < NOW() - make_interval(days => ${days})
          OR EXISTS (SELECT 1 FROM owner_confirm_links k WHERE k.listing_id = u.id AND k.agency_id = u.agency_id AND k.revoked_at IS NULL AND k.decided_at IS NULL AND (k.answered_at IS NOT NULL OR k.expires_at > NOW())))`;

/** "Units to confirm": { answered, waiting, due } — the units this person may ask about; `brokerId` keeps one broker's (managers). */
async function listFor(pool, broker, { brokerId = null } = {}) {
  if (Authz.isDataEntry(broker) && !(await Owners.dataEntryOwnersOn(pool, broker.agency_id))) return { answered: [], waiting: [], due: [] };
  const mine = Authz.isManager(broker) || Authz.isDataEntry(broker) ? "" : ` AND u.broker_id = '${String(broker.id).replace(/[^0-9a-f-]/gi, "")}'::uuid`;
  const shown = Authz.isDataEntry(broker) ? " AND u.is_private IS NOT TRUE" : "";
  const { rows } = await pool.query(
    `SELECT u.code, u.property_type, u.compound, u.confirmed_at, c.id AS link_id, c.answer, c.new_price, c.answered_at, c.created_at AS asked_at
       FROM listings u
       LEFT JOIN LATERAL (SELECT * FROM owner_confirm_links c WHERE c.listing_id = u.id AND c.agency_id = u.agency_id AND c.revoked_at IS NULL AND c.decided_at IS NULL AND (c.answered_at IS NOT NULL OR c.expires_at > NOW()) ORDER BY c.created_at DESC LIMIT 1) c ON TRUE
      WHERE u.agency_id = $1 AND u.status = 'active' AND ${Vis.units("u")}${mine}${shown}
        AND ${dueSql("$2")} AND ($3::uuid IS NULL OR u.broker_id = $3)
      ORDER BY COALESCE(u.confirmed_at, u.created_at) LIMIT 100`,
    [broker.agency_id, DUE_DAYS, brokerId]
  );
  return { answered: rows.filter((r) => r.answered_at), waiting: rows.filter((r) => r.link_id && !r.answered_at), due: rows.filter((r) => !r.link_id) };
}

module.exports = { ANSWERS, ANSWER_WORDS, LINK_DAYS, DUE_DAYS, dueSql, mayAsk, create, confirmByPhone, resolve, answer, pendingFor, decide, listFor };
