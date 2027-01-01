// lib/compareLinks.js — Client comparisons (Release A, C7): /<agency-slug>/compare/<token> compares 2 or 3 of the
// agency's active units side by side. Same rules as share links (lib/shareLinks.js): the token is stored hashed, link
// previews and the agency's own brokers are not counted, and the broker who sent it gets an alert at most every 6 hours.
"use strict";

const crypto = require("crypto");
const Links = require("./links");
const Notifications = require("./notifications");
const Store = require("./listingStore");
const Share = require("./shareLinks");
const { canView } = require("./authz");
const Vis = require("../lib/visibility");

const MAX_UNITS = 5;
const ANSWERS = ["like", "no", "viewing"];
const REASONS = {
  price: ["السعر عالي", "Price"],
  installment: ["القسط عالي", "Installment"],
  location: ["المكان مش مناسب", "Location"],
  size: ["المساحة مش مناسبة", "Size"],
  delivery: ["ميعاد الاستلام", "Delivery date"],
  other: ["سبب تاني", "Something else"]
};
const ANSWER_WORDS = { like: ["عجبته", "likes it"], no: ["مش مناسبة", "not for them"], viewing: ["عايز يعاين", "wants a showing"] };
const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const looksLikeToken = (t) => typeof t === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(t);

/** Codes typed by the broker ("BD-1, BD-2 BD-3") → upper case, upper case, once each. */
function parseCodes(input) {
  const out = [];
  for (const c of [].concat(input || []).join(" ").split(/[\s,،]+/)) {
    const code = c.replace(/^#/, "").trim().toUpperCase();
    if (code && !out.includes(code)) out.push(code);
  }
  return out;
}

/** New comparison link: { ok, token, url, codes } | { error: "count" | "missing" (codes) | "lead" | "plan" }. */
async function createCompareLink(pool, broker, input, { lang = "ar", planState = null, lead: leadKey = null } = {}) {
  const codes = parseCodes(input);
  if (codes.length < 2 || codes.length > MAX_UNITS) return { error: "count" };
  if ((planState || (await require("./planGuard").stateOf(pool, broker.agency_id))).restricted) return { error: "plan" };
  let lead = null;
  if (leadKey) {
    lead = await require("../services/leads").getLead(pool, broker, leadKey);
    if (!lead) return { error: "lead" };
  }
  const listings = [];
  const missing = [];
  for (const code of codes) {
    const l = await Store.findByCode(pool, broker.agency_id, code);
    if (!l || !canView(broker, l) || Share.unshareable(l)) missing.push(code);
    else listings.push(l);
  }
  if (missing.length) return { error: "missing", missing };
  const { rows } = await pool.query("SELECT slug FROM agencies WHERE id = $1", [broker.agency_id]);
  const token = crypto.randomBytes(16).toString("base64url");
  await pool.query("INSERT INTO compare_links (token_hash, agency_id, broker_id, listing_ids, lang, lead_id) VALUES ($1, $2, $3, $4::uuid[], $5, $6)", [
    sha256(token),
    broker.agency_id,
    broker.id,
    listings.map((l) => l.id),
    lang === "en" ? "en" : "ar",
    lead?.id || null
  ]);
  return { ok: true, token, url: Links.compareUrl(rows[0].slug, token), codes: listings.map((l) => l.code) };
}

/** { link, listings (in the broker's order), agency, broker } for a public URL, or null. */
async function resolveCompareLink(pool, slug, token) {
  if (!looksLikeToken(token)) return null;
  const { rows } = await pool.query(
    `SELECT c.*, a.name AS agency_name, a.logo_url AS agency_logo_url, a.phone AS agency_phone, a.slug AS agency_slug
       FROM compare_links c JOIN agencies a ON a.id = c.agency_id
      WHERE c.token_hash = $1 AND a.slug = $2 AND c.revoked_at IS NULL AND c.expires_at > NOW()`,
    [sha256(token), String(slug).toLowerCase()]
  );
  const link = rows[0];
  if (!link) return null;
  const { rows: units } = await pool.query("SELECT * FROM listings WHERE " + Vis.allUnits() + " AND id = ANY($1::uuid[]) AND agency_id = $2", [link.listing_ids, link.agency_id]);
  // Checked again on every open: a unit made private or held back after sharing shows as unavailable.
  const listings = link.listing_ids.map((id) => units.find((u) => u.id === id)).filter(Boolean)
    .map((u) => (Share.unshareable(u) === "held_back" ? { ...u, status: "held_back" } : u));
  let broker = null;
  if (link.broker_id) {
    const b = await pool.query("SELECT id, agency_id, name, role, phone_number, phone_normalized, contact_phone, preferred_lang, is_active, notify_prefs FROM brokers WHERE id = $1 AND agency_id = $2", [link.broker_id, link.agency_id]);
    broker = b.rows[0] || null;
  }
  return {
    link,
    listings,
    agency: { id: link.agency_id, name: link.agency_name, logo_url: link.agency_logo_url ? require("./supabase").photoUrl(link.agency_logo_url) : null, phone: link.agency_phone, slug: link.agency_slug },
    broker
  };
}

/** Counts a client open and alerts the broker (never a link preview or the agency's own brokers). */
async function recordOpen(pool, resolved, { userAgent = "", viewerAgencyId = null } = {}) {
  const { link, broker, listings } = resolved;
  if (Share.isBot(userAgent) || viewerAgencyId === link.agency_id || Share.isPreviewWindow(link.created_at)) return { counted: false, alerted: false };
  const { rows } = await pool.query(
    `UPDATE compare_links SET open_count = open_count + 1, last_opened_at = NOW(),
       last_alert_at = CASE WHEN last_alert_at IS NULL OR last_alert_at < NOW() - make_interval(hours => $2) THEN NOW() ELSE last_alert_at END
     WHERE token_hash = $1 AND (last_opened_at IS NULL OR last_opened_at < NOW() - INTERVAL '10 seconds') RETURNING open_count, (last_alert_at = last_opened_at) AS alert`,
    [link.token_hash, Share.ALERT_EVERY_HOURS]
  );
  // Another open in the last seconds (a page that loads twice): one open.
  if (!rows.length) return { counted: false, alerted: false };
  const alert = Boolean(rows[0]?.alert) && broker?.is_active;
  if (alert) {
    const en = broker.preferred_lang === "en";
    const codes = listings.map((l) => l.code).join(", ");
    await Notifications.notifyBroker(pool, broker, {
      kind: "share_opened",
      dedupeKey: `compare_opened:${link.token_hash.slice(0, 24)}:${rows[0].open_count}`,
      title: en ? `👀 Your client opened the comparison of ${codes}. A good moment to follow up.` : `👀 الليد فتح المقارنة بين ${codes}. وقت مناسب تتابع معاه.`,
      url: `/app/links?focus=compare:${link.token_hash}#sent-link`,
      push: { title: en ? "👀 Client opened your comparison" : "👀 الليد فتح المقارنة", body: codes }
    }).catch((e) => console.warn("Compare-open notification failed:", e.message));
  }
  return { counted: true, alerted: Boolean(alert) };
}

/** The client's answers on one link: { [listingId]: { answer, reason } }. */
async function answersOf(pool, tokenHash) {
  const { rows } = await pool.query("SELECT listing_id, answer, reason FROM shortlist_answers WHERE token_hash = $1", [tokenHash]);
  return Object.fromEntries(rows.map((r) => [r.listing_id, { answer: r.answer, reason: r.reason }]));
}

/**
 * Records the client's answer on one unit of a resolved link; a changed answer tells the broker and the lead.
 * → { ok } | { error: "unit" | "answer" }. The caller has already excluded bots and the agency's own people.
 */
async function saveAnswer(pool, resolved, code, answer, reason = null, { byBroker = false } = {}) {
  const { link, listings } = resolved;
  const unit = listings.find((l) => l.code === code);
  if (!unit || unit.status !== "active") return { error: "unit" };
  if (!ANSWERS.includes(answer)) return { error: "answer" };
  const why = answer === "no" && Object.hasOwn(REASONS, reason) ? reason : null;
  const { rows } = await pool.query(
    `INSERT INTO shortlist_answers (token_hash, agency_id, listing_id, answer, reason) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (token_hash, listing_id) DO UPDATE SET answer = EXCLUDED.answer, reason = EXCLUDED.reason, updated_at = now()
       WHERE shortlist_answers.answer IS DISTINCT FROM EXCLUDED.answer OR shortlist_answers.reason IS DISTINCT FROM EXCLUDED.reason
     RETURNING 1`,
    [link.token_hash, link.agency_id, unit.id, answer, why]
  );
  if (rows.length) await tellAnswer(pool, resolved, unit, answer, why, byBroker).catch((e) => console.warn("Shortlist answer alert failed:", e.message));
  return { ok: true };
}

/** The lead's timeline and the sender's alert (alerts of one kind within minutes are merged into one). */
async function tellAnswer(pool, { link, broker }, unit, answer, why, byBroker = false) {
  const Leads = require("../services/leads");
  const lead = link.lead_id ? (await pool.query("SELECT * FROM leads WHERE " + Vis.leads("leads") + " AND id = $1 AND agency_id = $2", [link.lead_id, link.agency_id])).rows[0] : null;
  const to = broker?.is_active ? broker : await Leads.firstActiveManager(pool, link.agency_id);
  const en = to?.preferred_lang === "en";
  const words = `${unit.code}: ${ANSWER_WORDS[answer][en ? 1 : 0]}${why ? ` (${REASONS[why][en ? 1 : 0]})` : ""}`;
  if (lead) {
    await Leads.addSystemNote(pool, lead, { note: words });
    if (answer === "no" && to) await require("../services/leadRequests").setMatchStatus(pool, to, lead.id, unit.id, { status: "dismissed", dismissReason: why });
  }
  // The broker who wrote it down needs no alert about it.
  if (!to || byBroker) return;
  const title = en ? `💬 Client answered on your shortlist. ${words}` : `💬 الليد رد على الترشيحات. ${words}`;
  await Notifications.notifyBroker(pool, to, {
    kind: "share_opened",
    dedupeKey: `shortlist:${link.token_hash.slice(0, 24)}:${unit.id.slice(0, 8)}:${answer}:${why || ""}`,
    leadId: lead?.id || null,
    title,
    url: lead ? `/app/leads/${require("../domain/leadCard").refLabel(lead.ref)}${answer === "viewing" ? `?unit=${encodeURIComponent(unit.code)}#viewing` : ""}` : "/app/compare",
    push: { title: en ? "💬 Shortlist answer" : "💬 رد على الترشيحات", body: words }
  });
}

/** What the client said by phone or in a chat, written down by the broker who sent the shortlist. */
async function recordByBroker(pool, broker, tokenHash, code, answer, reason = null) {
  const { rows: [link] } = await pool.query("SELECT * FROM compare_links WHERE token_hash = $1 AND agency_id = $2 AND broker_id = $3 AND revoked_at IS NULL", [String(tokenHash), broker.agency_id, broker.id]);
  if (!link) return { error: "not_found" };
  const { rows: listings } = await pool.query("SELECT * FROM listings WHERE " + Vis.units("listings") + " AND id = ANY($1::uuid[]) AND agency_id = $2", [link.listing_ids, broker.agency_id]);
  return saveAnswer(pool, { link, listings, broker }, code, answer, reason, { byBroker: true });
}

/** The broker's recent comparisons with their opens and the client's answers. */
async function linksOf(pool, broker) {
  const { rows } = await pool.query(
    `SELECT c.token_hash, c.created_at, c.open_count, c.last_opened_at, c.lang,
            (SELECT COALESCE(json_agg(json_build_object('code', l.code, 'answer', s.answer, 'reason', s.reason) ORDER BY s.updated_at), '[]')
               FROM shortlist_answers s JOIN listings l ON l.id = s.listing_id AND ${Vis.units("l")} WHERE s.token_hash = c.token_hash) AS answers,
            ARRAY(SELECT l.code FROM unnest(c.listing_ids) WITH ORDINALITY u(id, n) JOIN listings l ON l.id = u.id AND l.agency_id = c.agency_id AND ${Vis.units("l")} ORDER BY u.n) AS codes
       FROM compare_links c WHERE c.agency_id = $1 AND c.broker_id = $2 AND c.revoked_at IS NULL ORDER BY c.created_at DESC LIMIT 20`,
    [broker.agency_id, broker.id]
  );
  return rows;
}

module.exports = { MAX_UNITS, ANSWERS, REASONS, ANSWER_WORDS, parseCodes, createCompareLink, resolveCompareLink, recordOpen, answersOf, saveAnswer, recordByBroker, linksOf };
