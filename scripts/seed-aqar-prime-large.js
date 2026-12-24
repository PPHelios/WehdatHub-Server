// scripts/seed-aqar-prime-large.js — The large Aqar Prime set (tests/fixtures/aqar-prime/large.js): ~30 people, 300 units, ~150 leads with
// calls, showings, stage moves, follow-ups, viewings, deals and campaigns, spread over 90 days back and 30 days ahead of the run day.
// Usage: node --env-file=.env scripts/seed-aqar-prime-large.js --agency <id>
// Images are not uploaded: each unit gets 15 random image links from IMAGE_URLS (no file leaves the machine).
// The agency must be empty of leads and AQP units: run scripts/reset-aqar-prime.js first (it keeps the two role-switch phones).
"use strict";

const { withTransaction } = require("../lib/db");
const L = require("../lib/listing");
const Rules = require("../domain/fieldRules");
const Store = require("../lib/listingStore");
const Seed = require("./seed-aqar-prime");
const { generate } = require("../tests/fixtures/aqar-prime/large");

const cairoDay = (d) => new Date(d.getTime() + 2 * 3600 * 1000).toISOString().slice(0, 10);

function draftOf(u, owner) {
  const price = u.sale || u.rent;
  const d = {
    property_type: u.t, listing_type: u.rent ? "rent" : "sale", market: u.market, price_value: price, area_value: u.area, bedrooms: u.beds, bathrooms: u.baths,
    compound: u.compound, district: u.district, city: u.district, finishing: u.fin, furnishing: u.furn || null, feature_keys: u.features,
    details: { owner_name: owner.name, owner_phone: owner.phone }
  };
  if (u.text.title) d.title = u.text.title;
  if (u.text.description) d.details.clean_summary = u.text.description;
  if (u.cur) d.details.currency = u.cur;
  if (u.rentPeriod) d.details.rent_period = u.rentPeriod;
  if (u.delivery) d.delivery_year = u.delivery;
  if (u.market === "primary") {
    d.down_payment_value = Math.round(price * 0.1);
    d.payment_terms = { plans: [{ plan_id: "p8", name_ar: "خطة 8 سنوات", years: 8, down_payment_pct: 10, frequency: "quarterly" }] };
  } else if (u.market === "resale" && !u.rent) {
    const idx = Number(String(u.code).replace(/\D/g, "")) || 0;
    if (idx % 3 !== 0) d.is_ready = true;
    else { d.is_ready = false; d.delivery_year = 2027 + (Math.floor(idx / 3) % 3); }
    if (idx % 2 === 0) {
      const years = 3 + (idx % 4);
      const down = Math.round(price * (0.2 + (idx % 3) * 0.1));
      d.down_payment_value = down;
      d.remaining_amount = price - down;
      d.installment_years = years;
      d.payment_frequency = "quarterly";
      d.installment_value = Math.round((price - down) / (years * 4));
    }
  }
  return d;
}

/** `self` = the staging test phones: the first takes a broker's seat (its leads, showings and deals), the others get rows of their own. */
async function seedPeople(pool, agencyId, people, self = []) {
  const byKey = {};
  for (const [i, phone] of self.entries()) {
    const seat = i === 0 ? people.find((p) => p.key === "b1") : null;
    const found = await pool.query("SELECT * FROM brokers WHERE agency_id = $1 AND phone_normalized = $2", [agencyId, phone]);
    const row = found.rows[0] || (await pool.query("INSERT INTO brokers (agency_id, phone_number, name, role, preferred_lang, is_active) VALUES ($1, $2, $3, $4, 'en', true) RETURNING *", [agencyId, phone, i ? `Haytham ${i + 1}` : "Haytham", seat ? seat.role : "owner"])).rows[0];
    if (seat) byKey[seat.key] = row;
  }
  for (const p of people.filter((x) => !byKey[x.key])) {
    const phone = `2${p.phone}`;
    const found = await pool.query("SELECT * FROM brokers WHERE agency_id = $1 AND phone_normalized = $2", [agencyId, phone]);
    if (found.rows.length) { byKey[p.key] = found.rows[0]; continue; }
    const { rows } = await pool.query(
      "INSERT INTO brokers (agency_id, phone_number, name, role, preferred_lang, is_active) VALUES ($1, $2, $3, $4, $5, true) RETURNING *",
      [agencyId, phone, p.name, p.role, p.lang]
    );
    byKey[p.key] = rows[0];
  }
  for (const p of people.filter((x) => x.team)) await pool.query("UPDATE brokers SET team_lead_id = $2 WHERE id = $1", [byKey[p.key].id, byKey[p.team].id]);
  return byKey;
}

function distinctTitles(units) {
  const seen = new Set();
  for (const u of units.filter((x) => x.text.title)) {
    const ar = /[؀-ۿ]/.test(u.text.title);
    let title = u.text.title;
    if (seen.has(title)) title = `${title} - ${u.area} ${ar ? "متر" : "sqm"}`;
    for (let i = 2; seen.has(title); i++) title = `${u.text.title} - ${u.area} ${ar ? "متر" : "sqm"} (${i})`;
    seen.add(title);
    u.text.title = title;
  }
}

/** 34 distinct random photo links; each unit takes 15 of them at random. */
const IMAGE_URLS = Array.from({ length: 34 }, (_, i) => `https://picsum.photos/seed/aqp-${i + 1}/800/600`);

/** `data`: a smaller set of the same shape instead of the whole one (scripts/build-sample-offices.js); its `alias` points a role it leaves out to a person it has. */
async function seedLarge(pool, agencyId, { now = new Date(), selfPhones = [], data = null } = {}) {
  Seed.NOTIFY_OFF();
  const have = await pool.query("SELECT (SELECT count(*) FROM leads WHERE agency_id = $1)::int AS leads, (SELECT count(*) FROM listings WHERE agency_id = $1 AND code_norm LIKE 'AQP-%')::int AS units", [agencyId]);
  if (have.rows[0].leads || have.rows[0].units) throw new Error("The agency already has leads or AQP units: run scripts/reset-aqar-prime.js first.");
  const g = data || generate({ today: cairoDay(now) });
  const at = (ago, hour, min = 0) => Seed.cairoAt(now, ago, hour, min);
  // Something that already happened is never in the future: a time later than now moves back to just before now (same day).
  const past = (ago, hour, min = 0) => { const w = at(ago, hour, min); return w > now ? new Date(now.getTime() - 60000) : w; };
  const brokers = await seedPeople(pool, agencyId, g.people, selfPhones);
  for (const [key, to] of Object.entries(g.alias || {})) brokers[key] = brokers[to];
  const images = IMAGE_URLS;

  // Places first, so a compound is found by the area search.
  const places = new Map(g.units.filter((u) => u.compound).map((u) => [u.compound, u.district]));
  for (const [name, district] of places) {
    await pool.query("INSERT INTO map_places (name_key, name_en, district, approved) VALUES ($1, $2, $3, true) ON CONFLICT (name_key) DO NOTHING", [require("../domain/mapPlaces").placeKey(name), name, district]);
  }
  await require("../services/areas").linkPlacesFromDistrict(pool);

  // Units, through the listing path. Data entry and brokers create them, as in real use.
  const creators = g.creators || [...g.people.filter((p) => p.role === "broker"), ...g.people.filter((p) => p.role === "data_entry"), ...g.people.filter((p) => p.role === "team_lead")];
  let n = 0;
  // Staging shows the titles to a person: no two units read the same. (The tests count the plain set.)
  if (selfPhones.length) distinctTitles(g.units);
  for (const u of g.units) {
    const creator = brokers[creators[(n++ * 7) % creators.length].key];
    const ev = Rules.evaluate(L.composeFields({ draft: draftOf(u, g.owners[u.owner]), lang: u.text.title && /[؀-ۿ]/.test(u.text.title) ? "ar" : "en" }), { lang: "en" });
    if (!ev.ok) throw new Error(`${u.code} is not valid: ${ev.blockers.map((b) => b.label_en).join(", ")}`);
    const res = await withTransaction(pool, (db) => Store.createListing(db, creator, { fields: ev.listing, code: u.code, lang: "en" }));
    if (!res.listing) throw new Error(`${u.code} was not created: ${JSON.stringify(res).slice(0, 200)}`);
    const created = past(u.createdAgo, 10).toISOString();
    await pool.query("UPDATE listings SET status = $2, created_at = $3, updated_at = $3, confirmed_at = $3 WHERE id = $1", [res.listing.id, u.st === "sold" ? "sold" : u.st, created]);
    if (u.t === "office" || u.beds === null) await pool.query("UPDATE listings SET bedrooms = NULL WHERE id = $1", [res.listing.id]);
    for (const [i, key] of Seed.pickRandom(images, 15).entries()) {
      await pool.query("INSERT INTO listing_images (listing_id, agency_id, position, url, role) VALUES ($1, $2, $3, $4, NULL)", [res.listing.id, agencyId, i, key]);
    }
  }

  // Leads. A lead that ends in a deal starts at negotiation; the deal moves it, as in the app.
  const dealRefs = new Set(g.deals.map((d) => d.ref));
  const leadId = {};
  const manager = brokers.manager;
  for (const l of g.leads) {
    const who = l.who ? brokers[l.who] : null;
    const fu = l.fu ? { when: at(l.fu.ago, l.fu.hour), kind: l.fu.kind } : null;
    const { rows } = await pool.query(
      `INSERT INTO leads (agency_id, ref, assigned_broker_id, created_by_broker_id, name, phone_e164, phones, lawful_basis, stage, lost_reason, source, created_at, next_follow_up_at, follow_up_kind, follow_up_status)
       VALUES ($1,$2,$3,$4,$5,$6,ARRAY[$6],'consent',$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [agencyId, l.ref, who?.id || null, (who || manager).id, l.name, l.phone, dealRefs.has(l.ref) ? "negotiation" : l.stage, l.lost, l.source, past(l.ago, 9 + (l.ref % 9)), fu?.when || null, fu?.kind || null, fu ? "open" : null]
    );
    leadId[l.ref] = rows[0].id;
  }
  const last = {};
  for (const e of g.events) {
    const when = past(e.ago, e.hour, e.ref % 60);
    await pool.query("INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6)", [agencyId, leadId[e.ref], brokers[e.who].id, e.kind, JSON.stringify(e.data), when]);
    if (!last[e.ref] || when > last[e.ref]) last[e.ref] = when;
  }
  for (const [ref, when] of Object.entries(last)) await pool.query("UPDATE leads SET last_activity_at = $2 WHERE id = $1", [leadId[ref], when]);
  let vi = 0;
  for (const v of g.viewings) {
    await pool.query("INSERT INTO viewings (agency_id, lead_id, broker_id, starts_at, status, token_hash) VALUES ($1,$2,$3,$4,$5,$6)", [agencyId, leadId[v.ref], brokers[v.who].id, at(v.ago, v.hour), v.status, `aqar-large-${v.ref}-${vi++}`]);
  }

  // Deals, through services/deals, dated in the past. A unit in USD or EUR is priced at the rate the app uses when none is set.
  const Deals = require("../services/deals");
  const unitOf = new Map(g.units.map((u) => [u.code, u]));
  const dealOut = [];
  for (const d of g.deals) {
    const u = unitOf.get(d.unit);
    const price = u.cur === "USD" ? u.sale * 50 : u.cur === "EUR" ? u.sale * 55 : u.sale || u.rent * (u.rentPeriod === "yearly" ? 1 : 12);
    const r = await Deals.createDeal(pool, manager, { confirmDuplicate: true, confirmLeadSecondUnit: true,
      leadKey: leadId[d.ref], unitCode: d.unit, price, mode: "pct", pct: d.pct, status: d.status === "cancelled" ? "pending" : d.status, closingBrokerId: brokers[d.closer].id, markSold: d.status === "signed" || d.status === "paid", notes: selfPhones.length ? "Agreed after the second showing" : "Aqar Prime large test deal"
    }, { idemKey: `aqar-large-${d.ref}`, now: at(d.ago, 13) });
    if (r.error) throw new Error(`Deal for lead ${d.ref}: ${r.error}`);
    // A cancelled deal starts pending and is cancelled after, as in the app.
    if (d.status === "cancelled") await Deals.updateDeal(pool, manager, r.deal.id, { status: "cancelled" }, { now: at(Math.max(0, d.ago - 1), 15) });
    dealOut.push({ ref: d.ref, unit: d.unit, status: d.status });
  }

  // Campaigns: the five campaigns of the small set, each linked to the leads that came from its platform while it ran.
  let linked = 0;
  for (const c of Seed.CAMPAIGNS.map((x) => (selfPhones.length ? { ...x, name: x.name.replace("TikTok test", "TikTok short videos") } : x))) {
    const day = (ago) => cairoDay(at(ago, 12));
    const { rows } = await pool.query(
      "INSERT INTO campaigns (agency_id, name, platform, start_date, end_date, cost_egp, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$8,$7) RETURNING id",
      [agencyId, c.name, c.platform, day(c.from), day(c.to), c.cost, manager.id, selfPhones.length ? `${c.platform} campaign` : "Aqar Prime test campaign"]
    );
    for (const l of g.leads.filter((x) => x.source === c.platform && x.ago <= c.from && x.ago >= c.to)) {
      linked += (await pool.query("UPDATE leads SET campaign_id = $2 WHERE id = $1", [leadId[l.ref], rows[0].id])).rowCount;
    }
  }
  const coldOut = await seedColdCalls(pool, agencyId, brokers, g, { now, at, past });
  const projectsOut = await seedProjects(pool, agencyId, brokers.manager, g);
  return { projects: projectsOut, cold: coldOut, people: g.people.length, units: g.units.length, leads: g.leads.length, events: g.events.length, viewings: g.viewings.length, deals: dealOut.length, campaignLeads: linked, imagesPerUnit: 15 };
}

/** Primary projects through services/catalogue (the form's own path); offers are read from the notes, as the app does. */
async function seedProjects(pool, agencyId, manager, g) {
  const Catalogue = require("../services/catalogue");
  const out = { projects: 0, plans: 0, phases: 0, linked: 0 };
  for (const p of g.projects) {
    const r = await Catalogue.saveProject(pool, manager, {
      name: p.name, name_en: p.name_en, status: p.status, developer_name: p.developer[0], compound: p.compound, delivery_year: p.delivery_year, delivery_quarter: p.delivery_quarter,
      maintenance_pct: p.maintenance_pct, notes: p.notes, feature: p.features, property_types: p.property_types, bedrooms: p.bedrooms, area_acres: p.area_acres
    });
    if (r.error) throw new Error(`Project "${p.name_en}": ${JSON.stringify(r)}`);
    await pool.query("UPDATE developers SET name_en = $3 WHERE agency_id = $1 AND name = $2 AND name_en IS NULL", [agencyId, p.developer[0], p.developer[1]]);
    out.projects++;
    const phaseIds = [];
    for (const ph of p.phases) {
      const x = await Catalogue.savePhase(pool, manager, r.project.id, ph);
      if (x.error) throw new Error(`Phase of "${p.name_en}": ${JSON.stringify(x)}`);
      phaseIds.push(x.phase.id);
      out.phases++;
    }
    for (const pl of p.plans) {
      const x = await Catalogue.savePlan(pool, manager, r.project.id, { ...pl, phase_id: phaseIds[0] && pl.years === 8 ? phaseIds[0] : undefined });
      if (x.error) throw new Error(`Plan of "${p.name_en}": ${JSON.stringify(x)}`);
      out.plans++;
    }
    const codes = g.units.filter((u) => u.market === "primary" && u.compound === p.compound && u.st === "active").map((u) => u.code);
    if (codes.length) {
      const x = await Catalogue.linkUnits(pool, manager, r.project.id, { codes });
      if (x.error) throw new Error(`Link units of "${p.name_en}": ${JSON.stringify(x)}`);
      out.linked += codes.length;
    }
  }
  out.offers = await require("../services/projectOffers").sync(pool, agencyId);
  return out;
}

/**
 * Cold-call sheets, through the app's own import and call-result paths: planSheet → createSheet (dated when the list came in),
 * then each call as updateRowStatus by the assigned broker at the call's own time. Plus the messy upload as a sheet.
 */
async function seedColdCalls(pool, agencyId, brokers, g, { now, at, past }) {
  const ColdCalls = require("../services/coldCalls");
  const Fx = require("../tests/fixtures/aqar-prime/coldcalls");
  const manager = brokers.manager;
  const byKey = (k) => brokers[k];
  const out = { sheets: 0, rows: 0, calls: 0 };
  const nameOf = (key) => byKey(key).name;
  await pool.query("INSERT INTO cold_call_do_not_contact (agency_id, phone_e164) VALUES ($1, $2) ON CONFLICT DO NOTHING", [agencyId, Fx.DNC_PHONE]);
  const sheets = [
    ...g.cold.map((sh) => ({ title: sh.title, ago: sh.ago, rows: sh.rows.map((r, i) => ({ rowNumber: i + 2, cells: { name: r.name, phone: "+" + r.phone, area_or_compound: r.area, assigned: nameOf(r.assigned) }, calls: r.calls, key: r.assigned })) })),
    ...(g.creators ? [] : [{ title: "Messy upload sample", ago: 3, rows: Fx.ROWS.map((r, i) => ({ rowNumber: i + 2, cells: { name: r.name, phone: r.phone, area_or_compound: r.area, assigned: nameOf("b1") }, calls: [], key: "b1" })) }])
  ];
  for (const sh of sheets) {
    const when = at(sh.ago, 9);
    const plan = await ColdCalls.planSheet(pool, manager, { rows: sh.rows.map(({ rowNumber, cells }) => ({ rowNumber, cells })) }, { title: sh.title, sourceLabel: "Cold Call" });
    if (plan.error) throw new Error(`Cold sheet "${sh.title}": ${plan.error}`);
    const made = await ColdCalls.createSheet(pool, manager, plan, { now: when });
    if (made.error) throw new Error(`Cold sheet "${sh.title}": ${made.error}`);
    out.sheets++;
    const { rows: stored } = await pool.query("SELECT id, row_num, version FROM cold_call_rows WHERE sheet_id = $1", [made.sheet.id]);
    const byRow = new Map(stored.map((r) => [r.row_num, r]));
    out.rows += stored.length;
    for (const row of sh.rows) {
      const rec = byRow.get(row.rowNumber - 1) || byRow.get(row.rowNumber);
      if (!rec) continue;
      let version = rec.version;
      for (const c of row.calls) {
        const callAt = past(c.ago, c.hour);
        const cb = c.status === "call_back" ? new Date(callAt.getTime() + c.days * 86400000 + 2 * 3600000).toISOString().slice(0, 16) : undefined;
        const r = await ColdCalls.updateRowStatus(pool, byKey(row.key), rec.id, { status: c.status, callbackAt: cb, notes: c.status === "not_interested" ? "Not interested for now" : undefined, version }, { now: callAt });
        if (r.error) throw new Error(`Cold row ${row.rowNumber} of "${sh.title}": ${r.error}`);
        version = r.row?.version ?? version + 1;
        out.calls++;
      }
    }
  }
  return out;
}

async function main() {
  const { createPool } = require("../lib/db");
  const args = process.argv.slice(2);
  const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : null);
  const agencyId = opt("--agency");
  if (!agencyId) return console.log("Usage: seed-aqar-prime-large.js --agency <id>");
  const pool = createPool();
  try {
    console.log(JSON.stringify(await seedLarge(pool, agencyId)));
  } finally {
    await pool.end();
  }
}

if (require.main === module) main().catch((err) => { console.error(err.message); process.exit(1); });

module.exports = { seedLarge };
