// scripts/seed-aqar-prime.js — Loads the "Aqar Prime" test agency (tests/fixtures/aqar-prime/): brokers, team links, approved
// places, units (through the app's own listing path: same codes, keys and search text as a real entry), and the CRM part
// (leads, calls, showings, viewings, deals through services/deals).
// Usage: node --env-file=.env scripts/seed-aqar-prime.js seed --agency <id> [--clean-units] [--images <dir>]
// The agency must already exist and have an owner and a manager. Units are skipped when their code exists. The CRM part is
// added only to an agency with no leads yet. Dates are counted back from the seed run's own day (Cairo), so the
// expectations in tests/fixtures/aqar-prime hold on the same day as the seed.
"use strict";

const { withTransaction } = require("../lib/db");
const L = require("../lib/listing");
const Rules = require("../domain/fieldRules");
const Store = require("../lib/listingStore");
const { PEOPLE, OWNERS, UNITS } = require("../tests/fixtures/aqar-prime/dataset");
const CRM = require("../tests/fixtures/aqar-prime/crm");

const NOTIFY_OFF = () => {
  require("../lib/notifications").notifyBroker = async () => ({ ok: true, skipped: true });
};

async function seedBrokers(pool, agencyId) {
  const byKey = {};
  for (const p of PEOPLE) {
    const phone = `2${p.phone}`;
    const found = await pool.query("SELECT * FROM brokers WHERE agency_id = $1 AND phone_normalized = $2", [agencyId, phone]);
    if (found.rows.length) {
      byKey[p.key] = found.rows[0];
      continue;
    }
    const { rows } = await pool.query(
      "INSERT INTO brokers (agency_id, phone_number, name, role, preferred_lang, is_active) VALUES ($1, $2, $3, $4, $5, true) RETURNING *",
      [agencyId, phone, p.lang === "en" ? p.name_en : p.name, p.role, p.lang]
    );
    byKey[p.key] = rows[0];
  }
  for (const p of PEOPLE.filter((x) => x.team)) {
    await pool.query("UPDATE brokers SET team_lead_id = $2 WHERE id = $1", [byKey[p.key].id, byKey[p.team].id]);
  }
  return byKey;
}

function draftOf(u) {
  const price = u.sale || u.rent;
  const owner = OWNERS[u.owner];
  const d = {
    property_type: u.t,
    listing_type: u.rent ? "rent" : "sale",
    market: u.market || "resale",
    price_value: price,
    area_value: u.area,
    bedrooms: u.beds,
    bathrooms: u.baths,
    compound: u.compound,
    district: u.district,
    city: u.district,
    finishing: u.fin || null,
    furnishing: u.furn || null,
    feature_keys: [],
    details: { owner_name: owner[0], owner_phone: owner[1] }
  };
  if (u.cur) d.details.currency = u.cur;
  if (u.rentPeriod) d.details.rent_period = u.rentPeriod;
  if (u.delivery) d.delivery_year = u.delivery;
  // A primary unit needs a payment plan (or a cash price), as the form asks.
  if (u.market === "primary") {
    d.down_payment_value = Math.round(price * 0.1);
    d.payment_terms = { plans: [{ plan_id: "p8", name_ar: "خطة 8 سنوات", years: 8, down_payment_pct: 10, frequency: "quarterly" }] };
  }
  return d;
}

/** Units: the listing path, one by one. Returns the codes made or skipped. */
/** Uploads the folder once (copies by content are skipped) and returns the stored keys. Same path as a real photo upload. */
async function uploadImages(agencyId, dir) {
  const fs = require("fs");
  const path = require("path");
  const Supabase = require("../lib/supabase");
  const seen = new Set();
  const keys = [];
  for (const name of fs.readdirSync(dir).sort()) {
    if (!/.(webp|jpe?g|png)$/i.test(name)) continue;
    const buf = fs.readFileSync(path.join(dir, name));
    const hash = require("crypto").createHash("sha256").update(buf).digest("hex");
    if (seen.has(hash)) continue;
    seen.add(hash);
    const key = await Supabase.uploadListingImage(agencyId, `listings/${agencyId}/aqar-prime/${hash.slice(0, 16)}.jpg`, buf);
    if (!key) throw new Error("Image upload failed: " + name);
    keys.push(key);
  }
  return keys;
}

/** Picks `count` different keys at random. */
function pickRandom(keys, count) {
  const pool = [...keys];
  const out = [];
  while (out.length < count && pool.length) out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  return out;
}

async function seedUnits(pool, agencyId, creator, images = []) {
  const compounds = new Map();
  for (const u of UNITS) compounds.set(u.compound, u.district);
  for (const [name, district] of compounds) {
    const key = require("../domain/mapPlaces").placeKey(name);
    await pool.query("INSERT INTO map_places (name_key, name_en, district, approved) VALUES ($1, $2, $3, true) ON CONFLICT (name_key) DO NOTHING", [key, name, district]);
  }
  await require("../services/areas").linkPlacesFromDistrict(pool);

  const made = [];
  for (const u of UNITS) {
    const exists = await pool.query("SELECT id FROM listings WHERE agency_id = $1 AND code_norm = $2", [agencyId, u.code.toUpperCase()]);
    if (exists.rowCount) {
      made.push({ code: u.code, skipped: true });
      continue;
    }
    const ev = Rules.evaluate(L.composeFields({ draft: draftOf(u), lang: "en" }), { lang: "en" });
    if (!ev.ok) throw new Error(`${u.code} is not valid: ${ev.blockers.map((b) => b.label_en).join(", ")}`);
    const res = await withTransaction(pool, (db) => Store.createListing(db, creator, { fields: ev.listing, code: u.code, lang: "en" }));
    if (!res.listing) throw new Error(`${u.code} was not created: ${JSON.stringify(res).slice(0, 200)}`);
    if (u.st) await pool.query("UPDATE listings SET status = $2 WHERE id = $1", [res.listing.id, u.st]);
    // A unit whose bedrooms are not known: the form needs them, so the blank is written after the entry.
    if (u.noBeds) await pool.query("UPDATE listings SET bedrooms = NULL WHERE id = $1", [res.listing.id]);
    for (const [i, key] of pickRandom(images, 15).entries()) {
      await pool.query("INSERT INTO listing_images (listing_id, agency_id, position, url, role) VALUES ($1, $2, $3, $4, NULL)", [res.listing.id, agencyId, i, key]);
    }
    made.push({ code: u.code, status: u.st || "active" });
  }
  return made;
}

/** Egypt is UTC+2 all year since 2023: a Cairo day at a given hour, counted back `ago` days from the seed day. */
function cairoAt(now, ago, hour, min = 0) {
  const today = new Date(now.getTime() + 2 * 3600 * 1000).toISOString().slice(0, 10);
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ago);
  return new Date(`${d.toISOString().slice(0, 10)}T${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}:00+02:00`);
}

/** The CRM part: leads, call and showing events, booked viewings, and deals through services/deals. */
async function seedCrm(pool, agencyId, brokers, { now = new Date() } = {}) {
  const Deals = require("../services/deals");
  const { rows: existing } = await pool.query("SELECT count(*)::int AS n FROM leads WHERE agency_id = $1", [agencyId]);
  if (existing[0].n) throw new Error("The agency already has leads: the CRM part is added to an agency with no leads.");
  const manager = brokers.manager;
  const leadId = {};
  const firstLeadOf = {};
  const dealRefs = new Set(CRM.DEALS.map((d) => d.ref));

  for (const l of CRM.LEADS) {
    const who = l.who ? brokers[l.who] : null;
    // A lead that closes a deal starts at negotiation: the deal moves it to won, as it does in the app.
    const stage = dealRefs.has(l.ref) ? "negotiation" : l.stage;
    const fu = l.fu ? { at: cairoAt(now, l.fu.ago, l.fu.hour), kind: l.fu.kind } : null;
    const { rows } = await pool.query(
      `INSERT INTO leads (agency_id, ref, assigned_broker_id, created_by_broker_id, name, phone_e164, phones, lawful_basis, stage, lost_reason, source, created_at, next_follow_up_at, follow_up_kind, follow_up_status)
       VALUES ($1, $2, $3, $4, $5, $6, ARRAY[$6], 'consent', $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [agencyId, l.ref, who?.id || null, (who || manager).id, l.name, `+2012${String(l.ref).padStart(8, "0")}`, stage, l.lost || null, l.source,
        cairoAt(now, l.ago, 9), fu?.at || null, fu?.kind || null, fu ? "open" : null]
    );
    leadId[l.ref] = rows[0].id;
    if (l.who && !firstLeadOf[l.who]) firstLeadOf[l.who] = rows[0].id;
  }

  const event = (key, kind, data, ago, i) => pool.query(
    "INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at) VALUES ($1, $2, $3, $4, $5::jsonb, $6)",
    [agencyId, firstLeadOf[key], brokers[key].id, kind, JSON.stringify(data), cairoAt(now, ago, 8 + (i % 4))]
  );
  for (const [key, series] of Object.entries(CRM.CALLS)) for (const [ago, n] of Object.entries(series)) for (let i = 0; i < n; i++) await event(key, "contacted", { outcome: "answered" }, Number(ago), i);
  for (const [key, series] of Object.entries(CRM.SHOWINGS)) for (const [ago, n] of Object.entries(series)) for (let i = 0; i < n; i++) await event(key, "follow_up_done", { kind: "viewing" }, Number(ago), i);

  for (const v of CRM.VIEWINGS) {
    await pool.query(
      "INSERT INTO viewings (agency_id, lead_id, broker_id, starts_at, status, token_hash) VALUES ($1, $2, $3, $4, $5, $6)",
      [agencyId, leadId[v.ref], brokers[v.who].id, cairoAt(now, v.ago, v.hour), v.status, `aqar-${v.ref}-${v.ago}`]
    );
  }

  const deals = [];
  for (const d of CRM.DEALS) {
    const r = await Deals.createDeal(pool, manager, { confirmDuplicate: true, confirmLeadSecondUnit: true,
      leadKey: leadId[d.ref],
      unitCode: d.unit,
      price: d.price,
      mode: "pct",
      pct: d.pct,
      status: d.status,
      closingBrokerId: brokers[d.closer].id,
      markSold: d.status !== "pending",
      notes: "Aqar Prime test deal"
    }, { idemKey: `aqar-prime-${d.ref}`, now: new Date(now.getTime() - 3600 * 1000) }); // an hour ago: the dashboard period ends at now, exclusive
    if (r.error) throw new Error(`Deal for lead ${d.ref}: ${r.error}`);
    deals.push({ ref: d.ref, unit: d.unit, status: d.status });
  }
  return { leads: CRM.LEADS.length, viewings: CRM.VIEWINGS.length, deals };
}

// Campaign test data: five campaigns over the last 90 days and ~60 extra leads (refs 1000+) tied to them, so the charts,
// verdicts and filters have something to show. Run on its own (the fixture tests count the plain CRM leads): seed-aqar-prime.js campaigns --agency <id>
// Safe to run twice: it stops when the agency already has campaigns.
const CAMPAIGNS = [
  // name, platform, from (days ago), to (days ago), cost EGP, leads, who (broker key)
  { name: "Zayed launch", platform: "Facebook", from: 80, to: 50, cost: 30000, leads: 18 }, // cheap leads: scale
  { name: "Summer reels", platform: "Instagram", from: 60, to: 30, cost: 24000, leads: 8 },
  { name: "Search brand", platform: "Google", from: 45, to: 15, cost: 18000, leads: 2 }, // dear leads: watch/stop
  { name: "PF featured units", platform: "Property Finder", from: 25, to: 5, cost: 15000, leads: 14 },
  { name: "TikTok test", platform: "TikTok", from: 14, to: 0, cost: 6000, leads: 0 }, // spend, no leads: stop
];

async function seedCampaigns(pool, agencyId, brokers = null, { now = new Date() } = {}) {
  const { rows: has } = await pool.query("SELECT count(*)::int AS n FROM campaigns WHERE agency_id = $1", [agencyId]);
  if (has[0].n) throw new Error("The agency already has campaigns.");
  const manager = brokers?.manager || (await pool.query("SELECT * FROM brokers WHERE agency_id = $1 AND role IN ('manager','admin','owner') ORDER BY created_at LIMIT 1", [agencyId])).rows[0];
  if (!manager) throw new Error("The agency has no manager to own the campaigns.");
  const team = (await pool.query("SELECT id FROM brokers WHERE agency_id = $1 AND is_active", [agencyId])).rows.map((r) => r.id);
  const day = (ago) => new Date(now.getTime() + 2 * 3600 * 1000 - ago * 86400000).toISOString().slice(0, 10);
  let ref = 1000, linked = 0;
  for (const c of CAMPAIGNS) {
    const { rows } = await pool.query(
      "INSERT INTO campaigns (agency_id, name, platform, start_date, end_date, cost_egp, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,'Aqar Prime test campaign',$7) RETURNING id",
      [agencyId, c.name, c.platform, day(c.from), day(c.to), c.cost, manager.id]
    );
    const span = Math.max(1, c.from - c.to);
    for (let i = 0; i < c.leads; i++) {
      const ago = c.from - Math.floor((i * span) / c.leads);
      const who = team[(ref + i) % team.length];
      await pool.query(
        `INSERT INTO leads (agency_id, ref, assigned_broker_id, created_by_broker_id, name, phone_e164, phones, lawful_basis, stage, source, campaign_id, created_at)
         VALUES ($1,$2,$3,$3,$4,$5,ARRAY[$5],'consent',$6,$7,$8,$9)`,
        [agencyId, ref, who, `${c.name} lead ${i + 1}`, `+2013${String(ref).padStart(8, "0")}`, i % 6 === 0 ? "interested" : i % 4 === 0 ? "contacted" : "new", c.platform, rows[0].id, cairoAt(now, ago, 9 + (i % 8))]
      );
      ref++; linked++;
    }
  }
  return { campaigns: CAMPAIGNS.length, leads: linked };
}

async function seedAqarPrime(pool, agencyId, { cleanUnits = false, crm = true, now = new Date(), imageDir = null } = {}) {
  NOTIFY_OFF();
  const brokers = await seedBrokers(pool, agencyId);
  if (cleanUnits) await pool.query("DELETE FROM listings WHERE agency_id = $1 AND code_norm LIKE 'AQP-%'", [agencyId]);
  const images = imageDir ? await uploadImages(agencyId, imageDir) : [];
  const units = await seedUnits(pool, agencyId, brokers.owner, images);
  const out = { brokers: Object.keys(brokers).length, units, images: images.length };
  if (crm) out.crm = await seedCrm(pool, agencyId, brokers, { now });
  return out;
}

async function main() {
  const { createPool } = require("../lib/db");
  const args = process.argv.slice(2);
  const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : null);
  if (args[0] !== "seed" && args[0] !== "campaigns") {
    console.log("Usage: seed-aqar-prime.js seed|campaigns --agency <id> [--clean-units]");
    return;
  }
  const agencyId = opt("--agency");
  if (!agencyId) throw new Error("Pass --agency <id>.");
  const pool = createPool();
  try {
    if (args[0] === "campaigns") return console.log(JSON.stringify(await seedCampaigns(pool, agencyId)));
    console.log(JSON.stringify(await seedAqarPrime(pool, agencyId, { cleanUnits: args.includes("--clean-units"), imageDir: opt("--images") })));
  } finally {
    await pool.end();
  }
}

if (require.main === module) main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});

module.exports = { seedAqarPrime, seedCampaigns, seedCrm, draftOf, cairoAt, CAMPAIGNS, uploadImages, pickRandom, NOTIFY_OFF };
