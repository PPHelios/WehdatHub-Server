// scripts/seed-golden.js — Deterministic golden dataset for Arabic QA (server, app, assistant & emulator).
// Usage:
//   node --env-file=.env scripts/seed-golden.js seed
//   node --env-file=.env scripts/seed-golden.js retime
//   node --env-file=.env scripts/seed-golden.js login <O|M|TL1|TL2|B1|B2|B3|B4|DE|S|F>
//   node --env-file=.env scripts/seed-golden.js expected
//   node --env-file=.env scripts/seed-golden.js verify
//   node --env-file=.env scripts/seed-golden.js clean
"use strict";

const fs = require("fs");
const path = require("path");
const { withTransaction, createPool } = require("../lib/db");
const Stages = require("../domain/leadStages");
const L = require("../lib/listing");
const Rules = require("../domain/fieldRules");
const WebAuth = require("../lib/webAuth");

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const SLUGS = ["golden-team", "golden-solo", "golden-fresh"];

const PEOPLE = [
  { key: "O", agency: "GT", name: "نور الشريف", role: "owner", phone: "201200000001", lang: "ar" },
  { key: "M", agency: "GT", name: "كريم سامي", role: "manager", phone: "201200000002", lang: "ar" },
  { key: "TL1", agency: "GT", name: "أحمد فؤاد", role: "team_lead", phone: "201200000003", lang: "ar" },
  { key: "TL2", agency: "GT", name: "محمد ربيع", role: "team_lead", phone: "201200000004", lang: "ar" },
  { key: "B1", agency: "GT", name: "منى علي", role: "broker", phone: "201200000005", team: "TL1", lang: "ar" },
  { key: "B2", agency: "GT", name: "علي حسن", role: "broker", phone: "201200000006", team: "TL1", lang: "ar" },
  { key: "B3", agency: "GT", name: "هنا لطفي", role: "broker", phone: "201200000007", team: "TL2", lang: "ar" },
  { key: "B4", agency: "GT", name: "Youssef Labib", role: "broker", phone: "201200000008", lang: "ar" },
  { key: "DE", agency: "GT", name: "دينا مجدي", role: "data_entry", phone: "201200000009", lang: "ar" },
  { key: "S", agency: "GS", name: "سمير منصور", role: "owner", phone: "201200000020", lang: "ar" },
  { key: "F", agency: "GF", name: "فريدة نبيل", role: "owner", phone: "201200000030", lang: "ar" },
];

const cairoDayYmd = (at) => Stages.cairoDay(at);
const atCairo = (baseNow, daysAgo, hour = 12, min = 0) => {
  const ymd = Stages.cairoDay(new Date(baseNow.getTime() - daysAgo * DAY));
  return Stages.fromCairoLocal(`${ymd}T${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`);
};
const laterToday = (now) => {
  const ymd = cairoDayYmd(now);
  const cap = Stages.fromCairoLocal(`${ymd}T23:50`);
  return new Date(Math.min(now.getTime() + 90 * 60 * 1000, cap.getTime()));
};

async function cleanGolden(pool) {
  return withTransaction(pool, async (db) => {
    await db.query("SET LOCAL session_replication_role = replica").catch(() => {});
    const { rows: agencies } = await db.query("SELECT id, slug FROM agencies WHERE slug = ANY($1::text[])", [SLUGS]);
    if (!agencies.length) return { cleaned: 0 };
    const ids = agencies.map((a) => a.id);
  const tables = [
    "cold_call_run_events", "cold_call_runs", "cold_call_rows", "cold_call_sheets", "cold_call_campaigns", "cold_call_do_not_contact",
    "commission_payments", "commissions", "commission_terms",
    "deal_money_allocations", "deal_money_entries", "deal_money_balances", "deal_splits", "deals",
    "leases", "viewings", "lead_matches", "saved_searches", "portal_enquiries", "lead_events", "leads",
    "unit_access_requests", "owner_change_requests", "listing_images", "listing_prices", "listing_status_events", "listings", "unit_owners", "projects", "developers",
    "share_links", "notifications", "lead_intakes", "broker_sessions", "web_sessions", "auth_codes", "brokers", "agencies"
  ];
    const { rows: existing } = await db.query("SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'agency_id'");
    const hasAgencyId = new Set(existing.map((r) => r.table_name));
    for (const t of tables) {
      if (t !== "agencies" && !hasAgencyId.has(t)) continue;
      const col = t === "agencies" ? "id" : "agency_id";
      await db.query(`DELETE FROM ${t} WHERE ${col} = ANY($1::uuid[])`, [ids]);
    }
    return { cleaned: agencies.length };
  });
}

function unitDraft(u) {
  return {
    property_type: u.type,
    listing_type: u.deal === "rent" ? "rent" : "sale",
    market: u.market || "resale",
    district: u.district,
    city: u.district,
    compound: u.compound || null,
    area_value: u.area,
    bedrooms: u.beds,
    bathrooms: u.baths || 2,
    floor_level: u.floor ?? null,
    finishing: u.finishing === undefined ? "fully_finished" : u.finishing,
    price_value: u.price,
    down_payment_value: u.down || null,
    installment_years: u.years || null,
    furnishing: u.furnished ? "furnished" : null,
    feature_keys: u.garden ? ["garden"] : [],
    details: {
      owner_name: u.ownerName || "مالك الوحدة",
      owner_phone: u.ownerPhone || "201099988877",
      currency: u.currency || "EGP",
    },
    description: u.desc || `${u.type} in ${u.compound || u.district}`,
  };
}

async function seedGolden(pool, { now = new Date() } = {}) {
  require("../lib/notifications").notifyBroker = async () => ({ ok: true, skipped: true });
  const Leads = require("../services/leads");
  const Deals = require("../services/deals");
  const Viewings = require("../services/viewings");
  const Store = require("../lib/listingStore");
  const LeadRequests = require("../services/leadRequests");
  const ColdCalls = require("../services/coldCalls");
  const ColdCallRuns = require("../services/coldCallRuns");
  const { TEST_PROJECTS } = require("./seed-ask");

  await cleanGolden(pool);

  // 1. Agencies
  const mkAgency = async (slug, name, plan, teamStyle, extra = {}) => {
    const { rows: [a] } = await pool.query(
      `INSERT INTO agencies (slug, name, plan, team_style, crm_settings, trial_ends_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6) RETURNING *`,
      [slug, name, plan, teamStyle, JSON.stringify(extra.crm_settings || {}), extra.trial_ends_at || null]
    );
    return a;
  };
  const gt = await mkAgency("golden-team", "جولدن هوم العقارية", "pilot", "structured", {
    crm_settings: { fx: { USD: 50 }, unit_check: { enabled: true, stale_days: 30 } },
  });
  const gs = await mkAgency("golden-solo", "سمير منصور العقارية", "solo", "shared");
  const gf = await mkAgency("golden-fresh", "فريدة العقارية", "trial", "structured", {
    trial_ends_at: new Date(now.getTime() + 2 * DAY).toISOString(),
  });
  const agencyByKey = { GT: gt, GS: gs, GF: gf };

  // 2. People
  const actors = {};
  for (const p of PEOPLE) {
    const ag = agencyByKey[p.agency];
    const { rows: [b] } = await pool.query(
      `INSERT INTO brokers (agency_id, phone_number, name, role, preferred_lang, is_active)
       VALUES ($1, $2, $3, $4, $5, true) RETURNING *`,
      [ag.id, p.phone, p.name, p.role, p.lang]
    );
    actors[p.key] = b;
  }
  for (const p of PEOPLE.filter((x) => x.team)) {
    await pool.query("UPDATE brokers SET team_lead_id = $2 WHERE id = $1", [actors[p.key].id, actors[p.team].id]);
    actors[p.key].team_lead_id = actors[p.team].id;
  }
  // Targets (calendar month): GT agency 10 deals / 600,000; B1 personal 3 deals
  await pool.query("UPDATE brokers SET target_deals = 10, target_commission = 600000 WHERE id = $1", [actors.O.id]);
  await pool.query("UPDATE brokers SET target_deals = 3 WHERE id = $1", [actors.B1.id]);

  // Website intake channel for GT
  await pool.query("INSERT INTO lead_intakes (agency_id, kind, name, enabled) VALUES ($1, 'website', 'Website', true)", [gt.id]).catch(() => {});

  // 3. Projects & Developer
  for (const p of TEST_PROJECTS) {
    await pool.query(
      "INSERT INTO projects (agency_id, name, name_en, district, city, status, notes) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [gt.id, p.name, p.name_en, p.district, p.city, p.status, p.notes]
    );
  }
  const { rows: [dev] } = await pool.query(
    "INSERT INTO developers (agency_id, name, name_en) VALUES ($1, 'بالم هيلز للتطوير', 'Palm Hills') RETURNING *",
    [gt.id]
  ).catch(() => ({ rows: [null] }));
  const { rows: [palmProj] } = await pool.query(
    "INSERT INTO projects (agency_id, developer_id, name, name_en, district, city, status, notes) VALUES ($1, $2, 'Palm QA Residence', 'Palm QA Residence', 'New Cairo', 'Cairo', 'selling', 'شقة 160 م سعرها = 8,000,000 مقدم 10% تقسيط 8 سنين') RETURNING *",
    [gt.id, dev?.id || null]
  );

  // 4. Units (GT R01..R17 + GS S1..S3)
  const UNIT_SPECS = [
    { key: "R01", type: "apartment", deal: "sale", district: "New Cairo", compound: "Hyde Park", beds: 3, area: 165, price: 6500000, floor: 3, finishing: "fully_finished", photos: 3, owner: "B1" },
    { key: "R02", type: "apartment", deal: "sale", district: "New Cairo", compound: "Hyde Park", beds: 2, area: 120, price: 4200000, down: 1000000, years: 5, floor: 0, finishing: "semi_finished", photos: 2, owner: "B2" },
    { key: "R03", type: "apartment", deal: "sale", district: "New Cairo", compound: "Mivida", beds: 3, area: 180, price: 9800000, floor: 5, finishing: "fully_finished", photos: 0, owner: "B1" },
    { key: "R04", type: "villa", deal: "sale", district: "Sheikh Zayed", compound: "Allegria", beds: 4, area: 350, price: 22000000, floor: null, finishing: "fully_finished", photos: 4, owner: "B3" },
    { key: "R05", type: "apartment", deal: "sale", district: "Sheikh Zayed", compound: "Beverly Hills", beds: 3, area: 150, price: 5100000, floor: 0, garden: true, finishing: "fully_finished", photos: 2, owner: "B3" },
    { key: "R06", type: "apartment", deal: "sale", district: "6th of October", beds: 2, area: 100, price: 2600000, floor: 2, finishing: "core_shell", photos: 1, owner: "DE", createdAt: new Date(now.getTime() - 2 * HOUR) },
    { key: "R07", type: "apartment", deal: "sale", district: "New Cairo", compound: "Hyde Park", beds: 3, area: 170, price: 150000, currency: "USD", floor: 2, finishing: "fully_finished", photos: 2, owner: "B2" },
    { key: "R08", type: "apartment", deal: "rent", district: "New Cairo", compound: "Hyde Park", beds: 2, area: 110, price: 25000, furnished: true, floor: 4, finishing: "fully_finished", photos: 3, owner: "B1", leaseEndDays: 200 },
    { key: "R09", type: "apartment", deal: "rent", district: "Sheikh Zayed", beds: 3, area: 140, price: 35000, floor: 1, finishing: "fully_finished", photos: 2, owner: "B4", leaseEndDays: 20 },
    { key: "R10", type: "studio", deal: "sale", district: "New Cairo", beds: 1, area: 60, price: 1900000, floor: 1, finishing: "fully_finished", photos: 1, owner: "DE", createdDays: 70, confirmedDays: 60 },
    { key: "R11", type: "apartment", deal: "sale", district: "New Cairo", beds: 3, area: 160, price: 5900000, floor: 4, finishing: "semi_finished", photos: 2, owner: "B4", hidden: true, confirmedDays: 45 },
    { key: "R12", type: "apartment", deal: "sale", district: "New Cairo", compound: "Hyde Park", beds: 3, area: 165, price: 6450000, floor: 3, finishing: "fully_finished", photos: 2, owner: "B2" },
    { key: "R13", type: "apartment", deal: "sale", district: "New Capital", beds: 3, area: 140, price: 3700000, floor: 2, finishing: null, photos: 0, owner: "DE", createdDays: 3 },
    { key: "R14", type: "apartment", deal: "sale", district: "New Cairo", beds: 3, area: 160, price: 6000000, floor: 2, finishing: "fully_finished", photos: 1, owner: "B1", status: "archived" },
    { key: "R15", type: "villa", deal: "sale", district: "Sheikh Zayed", beds: 5, area: 400, price: 30000000, floor: null, finishing: "fully_finished", photos: 1, owner: "B3", status: "sold" },
    { key: "R16", type: "duplex", deal: "sale", district: "New Cairo", beds: 4, area: 250, price: 11000000, floor: 6, finishing: "fully_finished", photos: 2, owner: "B1" },
    { key: "R17", type: "apartment", deal: "rent", district: "Sheikh Zayed", beds: 2, area: 100, price: 15000, floor: 2, finishing: "fully_finished", photos: 1, owner: "B3", leaseEndDays: -10 },
  ];

  const units = {};
  for (const u of UNIT_SPECS) {
    if (u.compound) {
      await pool.query(
        "INSERT INTO map_places (name_key, name_en, district, approved) VALUES ($1, $2, $3, true) ON CONFLICT (name_key) DO NOTHING",
        [require("../domain/mapPlaces").placeKey(u.compound), u.compound, u.district]
      ).catch(() => {});
    }
  }
  await require("../services/areas").linkPlacesFromDistrict(pool).catch(() => {});
  require("../services/mapPlaces").clearCache?.();
  for (const u of UNIT_SPECS) {
    const actor = actors[u.owner];
    const draft = unitDraft(u);
    const ev = Rules.evaluate(L.composeFields({ draft, lang: "ar" }), { lang: "ar" });
    const fields = ev.listing || { ...draft, property_type: u.type, deal_type: u.deal, market: "resale" };
    fields.details = { ...(fields.details || {}), qa_key: u.key, currency: u.currency || "EGP", ...(u.hidden ? { contact_hidden: true } : {}) };
    const res = await withTransaction(pool, (db) => Store.createListing(db, actor, { fields, code: null, lang: "ar" }));
    if (!res.listing) throw new Error(`Unit ${u.key} failed: ${JSON.stringify(res)}`);
    const row = res.listing;
    units[u.key] = row;

    const created = u.createdAt || (u.createdDays ? atCairo(now, u.createdDays) : atCairo(now, 10));
    const confirmed = u.confirmedDays ? atCairo(now, u.confirmedDays) : created;
    const status = u.status || "active";
    await pool.query(
      `UPDATE listings SET status = $2, created_at = $3, updated_at = $4, confirmed_at = $4 WHERE id = $1`,
      [row.id, status, created.toISOString(), confirmed.toISOString()]
    );
    for (let i = 0; i < u.photos; i++) {
      await pool.query(
        "INSERT INTO listing_images (agency_id, listing_id, position, url) VALUES ($1, $2, $3, $4)",
        [gt.id, row.id, i, `https://example.invalid/${u.key}-${i + 1}.jpg`]
      );
    }
    if (u.leaseEndDays !== undefined) {
      const startYmd = Stages.cairoDay(new Date(now.getTime() + (u.leaseEndDays - 365) * DAY));
      await pool.query(
        `INSERT INTO leases (agency_id, listing_id, broker_id, tenant_name, start_date, months, rent, remind)
         VALUES ($1, $2, $3, 'مستأجر تجريبي', $4, 12, $5, true)`,
        [gt.id, row.id, actor.id, startYmd, u.price]
      );
    }
  }

  // GS units S1..S3
  for (const su of [
    { key: "S1", type: "apartment", deal: "sale", district: "New Cairo", beds: 3, area: 140, price: 4000000, photos: 1, owner: "S" },
    { key: "S2", type: "apartment", deal: "rent", district: "Sheikh Zayed", beds: 2, area: 110, price: 20000, photos: 1, owner: "S" },
    { key: "S3", type: "villa", deal: "sale", district: "Sheikh Zayed", beds: 4, area: 300, price: 15000000, photos: 1, owner: "S" },
  ]) {
    const draft = unitDraft(su);
    const ev = Rules.evaluate(L.composeFields({ draft, lang: "ar" }), { lang: "ar" });
    const fields = ev.listing || draft;
    fields.details = { ...(fields.details || {}), qa_key: su.key };
    const res = await withTransaction(pool, (db) => Store.createListing(db, actors.S, { fields, code: null, lang: "ar" }));
    units[su.key] = res.listing;
  }

  // 5. Leads
  let phoneSeq = 1;
  const nextPhone = () => `20120000${String(1000 + phoneSeq++).slice(-4)}`;
  const leads = {};
  async function mkLead(idKey, name, { agency = gt, assigned = null, stage = "new", lost = null, createdAt, lastContactAt = null, callDueAt = null, viewingAt = null, viewingUnit = null, viewingKind = "booking", retimeTag = null, source = "Facebook" } = {}) {
    const creator = agency === gs ? actors.S : actors.M;
    const assignee = assigned ? actors[assigned] : null;
    const res = await Leads.captureLead(pool, creator, {
      phones: nextPhone(), name, kind: "buyer", source, assignTo: assignee ? assignee.id : null,
    }, { quiet: true });
    if (!res.lead) throw new Error(`Lead ${idKey} failed: ${JSON.stringify(res)}`);
    const lead = res.lead;
    const actor = assignee || creator;
    if (stage !== "new") {
      await Leads.setStage(pool, actor, lead.id, { stage, lostReason: lost });
    }
    if (callDueAt) {
      await Leads.setFollowUp(pool, actor, lead.id, { at: callDueAt, kind: "call", note: `متابعة ${idKey}`, now: new Date(callDueAt.getTime() - 2 * DAY) });
    } else if (viewingAt && viewingKind === "followup") {
      await Leads.setFollowUp(pool, actor, lead.id, { at: viewingAt, kind: "viewing", note: `معاينة ${idKey}`, now });
    } else if (viewingAt && viewingKind === "booking") {
      // schedule() checks the real clock, which can be past the seed's pinned `now`: book ahead, then move it back.
      const clock = new Date(Math.max(now.getTime(), Date.now()));
      const futureAt = viewingAt > clock ? viewingAt : new Date(clock.getTime() + DAY);
      const vr = await Viewings.schedule(pool, actor, lead.id, { at: futureAt, listing: viewingUnit ? units[viewingUnit] : units.R01, place: "البوابة الرئيسية" });
      if (vr.viewing && futureAt !== viewingAt) {
        await pool.query("UPDATE viewings SET starts_at = $2 WHERE id = $1", [vr.viewing.id, viewingAt.toISOString()]);
        await pool.query("UPDATE leads SET next_follow_up_at = $2 WHERE id = $1", [lead.id, viewingAt.toISOString()]);
      }
    }
    await pool.query(
      `UPDATE leads SET created_at = $2::timestamptz, last_activity_at = $2::timestamptz,
              assigned_at = CASE WHEN assigned_broker_id IS NULL THEN NULL ELSE $2::timestamptz END,
              last_contact_at = $3::timestamptz
       WHERE id = $1`,
      [lead.id, createdAt.toISOString(), lastContactAt ? lastContactAt.toISOString() : null]
    );
    if (retimeTag) {
      await pool.query("UPDATE leads SET notes = $2 WHERE id = $1", [lead.id, `qa:${retimeTag}`]);
    }
    leads[idKey] = lead;
    return lead;
  }

  // Unassigned U1..U10
  for (const [k, nm, mins] of [["U1", "خالد", 30], ["U2", "Sherif", 30], ["U3", "ريم", 30]]) {
    await mkLead(k, nm, { createdAt: new Date(now.getTime() - mins * 60000) });
  }
  for (const [k, nm] of [["U4", "طارق"], ["U5", "Mai"], ["U6", "سلمى"]]) {
    await mkLead(k, nm, { createdAt: new Date(now.getTime() - 3 * HOUR) });
  }
  for (const [k, nm] of [["U7", "حسام"], ["U8", "Nada"], ["U9", "ياسر"]]) {
    await mkLead(k, nm, { createdAt: atCairo(now, 3) });
  }
  await mkLead("U10", "Rana Adel", { stage: "contacted", createdAt: atCairo(now, 15), lastContactAt: atCairo(now, 14) });

  // Waiting >1h W1..W5
  await mkLead("W1", "مصطفى كامل", { assigned: "B1", createdAt: new Date(now.getTime() - 2 * HOUR) });
  await mkLead("W2", "Hoda Samir", { assigned: "B1", createdAt: new Date(now.getTime() - 26 * HOUR) });
  await mkLead("W3", "عمرو جلال", { assigned: "B2", createdAt: new Date(now.getTime() - 5 * HOUR) });
  await mkLead("W4", "شيماء رأفت", { assigned: "B3", createdAt: new Date(now.getTime() - 3 * HOUR) });
  await mkLead("W5", "Karim Ezz", { assigned: "B4", createdAt: atCairo(now, 4) });

  // New under 1h N1, N2
  await mkLead("N1", "إسلام حمدي", { assigned: "B1", createdAt: new Date(now.getTime() - 20 * 60000), retimeTag: "N" });
  await mkLead("N2", "Dalia Fathy", { assigned: "B3", createdAt: new Date(now.getTime() - 20 * 60000), retimeTag: "N" });

  // Calls today C1..C6
  const lt = laterToday(now);
  await mkLead("C1", "وليد صبري", { assigned: "B1", stage: "contacted", createdAt: atCairo(now, 15), lastContactAt: atCairo(now, 1), callDueAt: lt, retimeTag: "C" });
  await mkLead("C2", "Laila Mounir", { assigned: "B2", stage: "interested", createdAt: atCairo(now, 15), lastContactAt: atCairo(now, 1), callDueAt: lt, retimeTag: "C" });
  await mkLead("C3", "تامر حسني", { assigned: "B2", stage: "contacted", createdAt: atCairo(now, 3), lastContactAt: atCairo(now, 1), callDueAt: lt, retimeTag: "C" });
  await mkLead("C4", "Sameh Wahba", { assigned: "B4", stage: "contacted", createdAt: atCairo(now, 40), lastContactAt: atCairo(now, 2), callDueAt: lt, retimeTag: "C" });
  await mkLead("C5", "نيرة شوقي", { assigned: "TL1", stage: "contacted", createdAt: atCairo(now, 3), lastContactAt: atCairo(now, 1), callDueAt: lt, retimeTag: "C" });
  await mkLead("C6", "Adel Imam", { assigned: "M", stage: "contacted", createdAt: atCairo(now, 40), lastContactAt: atCairo(now, 1), callDueAt: lt, retimeTag: "C" });

  // Late calls L1..L7
  await mkLead("L1", "منة شلبي", { assigned: "B1", stage: "contacted", createdAt: atCairo(now, 15), lastContactAt: atCairo(now, 5), callDueAt: atCairo(now, 1) });
  await mkLead("L2", "Ola Ramzy", { assigned: "B1", stage: "interested", createdAt: atCairo(now, 40), lastContactAt: atCairo(now, 12), callDueAt: atCairo(now, 10) });
  await mkLead("L3", "باسم يوسف", { assigned: "B2", stage: "contacted", createdAt: atCairo(now, 3), lastContactAt: atCairo(now, 2), callDueAt: new Date(now.getTime() - 2 * HOUR) });
  await mkLead("L4", "Nelly Karim", { assigned: "B3", stage: "negotiation", createdAt: atCairo(now, 15), lastContactAt: atCairo(now, 4), callDueAt: atCairo(now, 3) });
  await mkLead("L5", "هاني رمزي", { assigned: "B3", stage: "contacted", createdAt: atCairo(now, 40), lastContactAt: atCairo(now, 21), callDueAt: atCairo(now, 20) });
  await mkLead("L6", "Ghada Adel", { assigned: "B4", stage: "contacted", createdAt: atCairo(now, 40), lastContactAt: atCairo(now, 41), callDueAt: atCairo(now, 40) });
  await mkLead("L7", "رامي جمال", { assigned: "TL1", stage: "contacted", createdAt: atCairo(now, 15), lastContactAt: atCairo(now, 2), callDueAt: atCairo(now, 1) });

  // Viewings V1..V4, F1
  await mkLead("V1", "سارة الهواري", { assigned: "B1", stage: "viewing", createdAt: atCairo(now, 3), lastContactAt: atCairo(now, 1), viewingAt: lt, viewingUnit: "R01", retimeTag: "V" });
  await mkLead("V2", "Mohab Ali", { assigned: "B3", stage: "viewing", createdAt: atCairo(now, 15), lastContactAt: atCairo(now, 1), viewingAt: lt, viewingUnit: "R05", retimeTag: "V" });
  await mkLead("V3", "ندى بسيوني", { assigned: "B2", stage: "viewing", createdAt: atCairo(now, 15), lastContactAt: atCairo(now, 3), viewingAt: atCairo(now, 1), viewingUnit: "R02" });
  await mkLead("V4", "Tarek Lotfy", { assigned: "B1", stage: "viewing", createdAt: atCairo(now, 3), lastContactAt: atCairo(now, 1), viewingAt: atCairo(now, -1, 12, 0), viewingUnit: "R03" });
  await mkLead("F1", "يارا حافظ", { assigned: "B4", stage: "interested", createdAt: atCairo(now, 3), lastContactAt: atCairo(now, 1), viewingAt: atCairo(now, -2, 14, 0), viewingKind: "followup" });

  // Lost Z1..Z3 & Deal buyers X1..X10
  await mkLead("Z1", "Hazem Emam", { assigned: "B1", stage: "lost", lost: "السعر عالي", createdAt: atCairo(now, 15), lastContactAt: atCairo(now, 10) });
  await mkLead("Z2", "منار سعيد", { assigned: "B2", stage: "lost", lost: "اشترى من مكان تاني", createdAt: atCairo(now, 3), lastContactAt: atCairo(now, 2) });
  await mkLead("Z3", "Ashraf Zaki", { assigned: "B3", stage: "lost", lost: "مش بيرد", createdAt: atCairo(now, 40), lastContactAt: atCairo(now, 30) });

  const DEAL_BUYERS = [
    ["X1", "B1", "won"], ["X2", "B3", "won"], ["X3", "B2", "won"], ["X4", "B4", "won"],
    ["X5", "B1", "won"], ["X6", "B2", "won"], ["X7", "TL1", "won"], ["X8", "B3", "lost", "الصفقة اتلغت"],
    ["X9", "B4", "negotiation"], ["X10", "B4", "won"]
  ];
  for (const [k, br, st, lr] of DEAL_BUYERS) {
    await mkLead(k, `عميل ${k}`, { assigned: br, stage: st, lost: lr || null, createdAt: atCairo(now, 40), lastContactAt: atCairo(now, 41) });
  }

  // Lead requests & saved searches
  await LeadRequests.saveRequest(pool, actors.B1, leads.C1.id, { listing_type: "sale", property_types: ["apartment"], places: [{ kind: "area", key: "new_cairo" }], bedrooms_min: 3, bedrooms_max: 3, price_max: 7000000 });
  await LeadRequests.saveRequest(pool, actors.B2, leads.C2.id, { listing_type: "sale", property_types: ["villa"], places: [{ kind: "area", key: "sheikh_zayed" }] });
  await LeadRequests.saveRequest(pool, actors.B3, leads.L4.id, { listing_type: "sale", property_types: ["apartment"], places: [{ kind: "area", key: "new_cairo" }], bedrooms_min: 2, bedrooms_max: 2, price_max: 5000000 });
  await LeadRequests.saveRequest(pool, actors.B4, leads.F1.id, { listing_type: "rent", property_types: ["apartment"], places: [{ kind: "area", key: "new_cairo" }], price_max: 30000 });
  await LeadRequests.saveRequest(pool, actors.B2, leads.C3.id, { listing_type: "sale", property_types: ["apartment"], places: [{ kind: "area", key: "alexandria" }] });

  await pool.query("INSERT INTO saved_searches (agency_id, broker_id, name, query, filters, active) VALUES ($1, $2, 'التجمع 3 غرف تحت 7 مليون', 'شقة في التجمع 3 غرف تحت 7 مليون', '{}', true), ($1, $3, 'زايد فيلا', 'فيلا في زايد', '{}', false)", [gt.id, actors.B1.id, actors.B2.id]).catch(() => {});
  await pool.query("INSERT INTO portal_enquiries (agency_id, listing_id, unit_code, sender_name, sender_phone, message, status) VALUES ($1, $2, $3, 'سيف الدين', '201299990001', 'استفسار عن الوحدة', 'unread'), ($1, NULL, 'NO-CODE-99', 'نهاد', '201299990002', 'استفسار قديم', 'unread')", [gt.id, units.R01.id, units.R01.code]).catch(() => {});
  await pool.query("INSERT INTO unit_access_requests (agency_id, listing_id, broker_id, status) VALUES ($1, $2, $3, 'pending'), ($1, $2, $4, 'pending')", [gt.id, units.R11.id, actors.B2.id, actors.B4.id]).catch(() => {});
  const { rows: [uo] } = await pool.query("SELECT id FROM unit_owners WHERE agency_id = $1 LIMIT 1", [gt.id]);
  if (uo) {
    await pool.query("INSERT INTO owner_change_requests (agency_id, owner_id, new_value, requested_by, listing_id, status) VALUES ($1, $2, 'أحمد المالك', $3, $4, 'pending')", [gt.id, uo.id, actors.B1.id, units.R03.id]);
  }
  await pool.query("INSERT INTO notifications (agency_id, broker_id, kind, title, body, read_at) VALUES ($1, $2, 'inbox', 'رسالة ١', 'تفاصيل ١', NULL), ($1, $2, 'inbox', 'رسالة ٢', 'تفاصيل ٢', now()), ($1, $2, 'inbox', 'رسالة ٣', 'تفاصيل ٣', now())", [gt.id, actors.B1.id]).catch(() => {});
  await pool.query("INSERT INTO notifications (agency_id, broker_id, kind, title, body, read_at) VALUES ($1, $2, 'info', 'تنبيه ١', 'محتوى ١', NULL), ($1, $2, 'info', 'تنبيه ٢', 'محتوى ٢', NULL), ($1, $2, 'info', 'تنبيه ٣', 'محتوى ٣', now()), ($1, $2, 'info', 'تنبيه ٤', 'محتوى ٤', now()), ($1, $2, 'info', 'تنبيه ٥', 'محتوى ٥', now())", [gt.id, actors.M.id]).catch(() => {});

  // 6. Deals D1..D10
  async function mkDeal(idKey, { leadKey, dealType = "sale", market = "resale", closer, price, comm, external = 0, status = "signed", closedAt, unitCode = null, splitAmount = 0, currency = "EGP", balAgreed = null, alloc = null, collection = null, payout = null, devComm = null }) {
    const shares = splitAmount > 0 && comm > splitAmount
      ? [{ brokerId: actors[closer].id, pct: Math.round((splitAmount / comm) * 100000) / 1000, amount: splitAmount },
         { brokerId: actors.M.id, pct: Math.round(((comm - splitAmount) / comm) * 100000) / 1000, amount: comm - splitAmount }]
      : undefined;
    const r = await Deals.createDeal(pool, actors.O, { confirmDuplicate: true, confirmLeadSecondUnit: true,
      leadKey: leads[leadKey].id,
      unitCode,
      market,
      dealType,
      price,
      mode: "amount",
      amount: comm || 0,
      externalShare: external,
      // A deal with its own typed amount is signed first, so the automatic amount is not collected and can make way for it.
      status: balAgreed != null && status === "paid" ? "signed" : status,
      closingBrokerId: actors[closer].id,
      shares,
      markSold: false,
      notes: `qa:${idKey}`,
    }, {
      idemKey: `golden-${idKey}`,
      // A deal saved as paid records its collection when it is saved (money history can't be edited later), so save it on its closing day:
      // the seed then never depends on the real date.
      ...(closedAt && status === "paid" && balAgreed == null ? { now: closedAt } : {})
    });
    if (!r.deal) throw new Error(`Deal ${idKey} failed: ${JSON.stringify(r)}`);
    const d = r.deal;
    if (balAgreed != null) {
      await require("../services/dealSides").clearSideBalances(pool, gt.id, d.id);
      if (status === "paid") await pool.query("UPDATE deals SET status = 'paid', collected_at = now() WHERE id = $1", [d.id]);
    }
    if (closedAt) {
      await pool.query("UPDATE deals SET closed_at = $2, created_at = $2, signed_at = CASE WHEN signed_at IS NOT NULL THEN $2::timestamptz END, collected_at = CASE WHEN collected_at IS NOT NULL THEN $2::timestamptz END WHERE id = $1", [d.id, closedAt.toISOString()]);
    }
    if (balAgreed != null) {
      const { rows: [bal] } = await pool.query(
        "INSERT INTO deal_money_balances (agency_id, deal_id, currency, payer, agreed_minor) VALUES ($1, $2, $3, 'client', $4) RETURNING id",
        [gt.id, d.id, currency, Math.round(balAgreed * 100)]
      );
      if (alloc) {
        const minor = Math.round(alloc.amount * 100);
        const egpMinor = currency === "EGP" ? minor : currency === "USD" ? Math.round(alloc.amount * 50 * 100) : null;
        await pool.query(
          "INSERT INTO deal_money_allocations (agency_id, balance_id, broker_id, credit_minor, credit_egp_minor, rate_pct, earn_minor) VALUES ($1, $2, $3, $4, $5, 100, $4)",
          [gt.id, bal.id, actors[alloc.who].id, minor, egpMinor]
        );
      }
      if (collection) {
        await pool.query(
          "INSERT INTO deal_money_entries (agency_id, balance_id, kind, amount_minor, on_date, confirmed_at, confirmed_by, created_by, idem_key) VALUES ($1, $2, 'collection', $3, $4, $5, $6, $6, $7)",
          [gt.id, bal.id, Math.round(collection.amount * 100), cairoDayYmd(collection.at), collection.at.toISOString(), actors.O.id, `golden-col-${idKey}`]
        );
      }
      if (payout) {
        await pool.query(
          "INSERT INTO deal_money_entries (agency_id, balance_id, kind, broker_id, amount_minor, on_date, confirmed_at, confirmed_by, created_by, idem_key) VALUES ($1, $2, 'broker_payout', $3, $4, $5, $6, $7, $7, $8)",
          [gt.id, bal.id, actors[payout.who].id, Math.round(payout.amount * 100), cairoDayYmd(payout.at), payout.at.toISOString(), actors.O.id, `golden-pay-${idKey}`]
        );
      }
    }
    if (devComm) {
      await pool.query(
        `INSERT INTO commissions (agency_id, deal_id, project_id, developer_id, rate_pct, expected_amount, status, due_on, claimable_at)
         VALUES ($1, $2, $3, $4, 3, $5, $6, $7, $8) ON CONFLICT (deal_id) DO NOTHING`,
        [gt.id, d.id, palmProj.id, dev?.id || null, devComm.expected, devComm.status, devComm.dueAt ? cairoDayYmd(devComm.dueAt) : null, devComm.status === "claimable" ? now.toISOString() : null]
      );
    }
    return d;
  }

  await mkDeal("D1", { leadKey: "X1", closer: "B1", price: 5000000, comm: 100000, status: "paid", closedAt: atCairo(now, 2), splitAmount: 40000, balAgreed: 100000, alloc: { who: "B1", amount: 40000 }, collection: { amount: 60000, at: atCairo(now, 1) }, payout: { who: "B1", amount: 20000, at: now } });
  await mkDeal("D2", { leadKey: "X2", closer: "B3", price: 3000000, comm: 75000, external: 15000, status: "paid", closedAt: atCairo(now, 10), splitAmount: 25000, balAgreed: 75000, alloc: { who: "B3", amount: 25000 }, collection: { amount: 60000, at: atCairo(now, 9) } });
  await mkDeal("D3", { leadKey: "X3", market: "primary", closer: "B2", price: 8000000, comm: 240000, status: "signed", closedAt: new Date(now.getTime() - 3 * HOUR), splitAmount: 60000, devComm: { expected: 240000, status: "claimed", dueAt: atCairo(now, 1) } });
  await mkDeal("D4", { leadKey: "X4", dealType: "rent", unitCode: units.R09.code, closer: "B4", price: 20000, comm: 20000, status: "paid", closedAt: atCairo(now, 5), splitAmount: 10000 });
  await mkDeal("D5", { leadKey: "X5", closer: "B1", price: 200000, comm: 4000, currency: "USD", status: "paid", closedAt: atCairo(now, 3), splitAmount: 1500, balAgreed: 4000, alloc: { who: "B1", amount: 1500 }, collection: { amount: 2000, at: atCairo(now, 2) } });
  await mkDeal("D6", { leadKey: "X6", closer: "B2", price: 150000, comm: 3000, currency: "EUR", status: "paid", closedAt: atCairo(now, 12), splitAmount: 1000, balAgreed: 3000, alloc: { who: "B2", amount: 1000 } });
  await mkDeal("D7", { leadKey: "X7", closer: "TL1", price: 4000000, comm: 80000, status: "paid", closedAt: atCairo(now, 40), splitAmount: 30000 });
  const d8 = await mkDeal("D8", { leadKey: "X8", market: "primary", closer: "B3", price: 6000000, comm: 180000, status: "cancelled", closedAt: atCairo(now, 2) });
  await pool.query("UPDATE deals SET status = 'cancelled' WHERE id = $1", [d8.id]);
  await Leads.setStage(pool, actors.O, leads.X8.id, { stage: "lost", lostReason: "الصفقة اتلغت" });
  await mkDeal("D9", { leadKey: "X9", closer: "B4", price: 3500000, comm: 70000, status: "pending", closedAt: null });
  await Leads.setStage(pool, actors.O, leads.X9.id, { stage: "negotiation" });
  await mkDeal("D10", { leadKey: "X10", market: "primary", closer: "B4", price: 5000000, comm: 125000, status: "signed", closedAt: atCairo(now, 20), splitAmount: 30000, devComm: { expected: 125000, status: "claimable" } });

  // GS deal
  const gsLead = await mkLead("S-X1", "عميل سمير", { agency: gs, assigned: "S", stage: "won", createdAt: atCairo(now, 10), lastContactAt: atCairo(now, 11) });
  const gsDealRes = await Deals.createDeal(pool, actors.S, { confirmDuplicate: true, confirmLeadSecondUnit: true, leadKey: gsLead.id, market: "resale", dealType: "sale", price: 2000000, mode: "amount", amount: 40000, status: "paid", closingBrokerId: actors.S.id, markSold: false }, { idemKey: "golden-S-D1" });
  if (gsDealRes.deal) await pool.query("UPDATE deals SET closed_at = $2, created_at = $2, signed_at = CASE WHEN signed_at IS NOT NULL THEN $2::timestamptz END, collected_at = CASE WHEN collected_at IS NOT NULL THEN $2::timestamptz END WHERE id = $1", [gsDealRes.deal.id, atCairo(now, 2).toISOString()]);

  // GS leads
  await mkLead("S-L1", "عميل سولو جديد", { agency: gs, assigned: "S", createdAt: new Date(now.getTime() - 3 * HOUR) });
  await mkLead("S-L2", "عميل سولو اليوم", { agency: gs, assigned: "S", stage: "contacted", createdAt: atCairo(now, 5), lastContactAt: atCairo(now, 1), callDueAt: lt, retimeTag: "C" });
  await mkLead("S-L3", "عميل سولو متأخر", { agency: gs, assigned: "S", stage: "contacted", createdAt: atCairo(now, 5), lastContactAt: atCairo(now, 3), callDueAt: atCairo(now, 2) });

  // 7. Cold calls (GT)
  const ccRows = [];
  for (let i = 1; i <= 18; i++) {
    ccRows.push({ rowNumber: i, cells: { name: `عميل حملة ${i}`, phone: `01288000${String(i).padStart(3, "0")}` } });
  }
  ccRows.push({ rowNumber: 19, cells: { name: "مكرر", phone: "01288000001" } });
  ccRows.push({ rowNumber: 20, cells: { name: "رقم غلط", phone: "0100" } });
  const plan = await ColdCalls.planSheet(pool, actors.M, { rows: ccRows }, { title: "حملة التجمع ديسمبر", defaultAssigneeId: actors.B2.id });
  const createdSheet = await ColdCalls.createSheet(pool, actors.M, plan, { now });
  const sheetId = createdSheet.sheet.id;
  await ColdCallRuns.startRun(pool, actors.M, sheetId, "حملة التجمع ديسمبر");
  const sheetData = await ColdCalls.getSheet(pool, actors.M, sheetId, { limit: 30 });
  const sheetRows = sheetData.rows || [];
  // 4 answered, 3 no_answer, 1 do_not_call, 3 callback due today for B2
  for (let i = 0; i < 4 && sheetRows[i]; i++) await ColdCalls.updateRowStatus(pool, actors.B1, sheetRows[i].id, { status: "answered", version: sheetRows[i].version }, { now });
  for (let i = 4; i < 7 && sheetRows[i]; i++) await ColdCalls.updateRowStatus(pool, actors.B2, sheetRows[i].id, { status: "no_answer", version: sheetRows[i].version }, { now });
  if (sheetRows[7]) await ColdCalls.updateRowStatus(pool, actors.B2, sheetRows[7].id, { status: "do_not_call", version: sheetRows[7].version }, { now });
  for (let i = 8; i < 11 && sheetRows[i]; i++) await ColdCalls.updateRowStatus(pool, actors.B2, sheetRows[i].id, { status: "callback", callbackAt: lt.toISOString(), version: sheetRows[i].version }, { now });

  // Converted lead & unit CU1 today by B1, then aged to D-40
  if (sheetRows[0]) {
    const conv = await ColdCalls.convertRowToLead(pool, actors.B1, sheetRows[0].id, { name: "عميل محول", kind: "buyer" }, { now });
    if (conv.lead) {
      await Leads.setStage(pool, actors.B1, conv.lead.id, { stage: "contacted" });
      await pool.query("UPDATE leads SET created_at = $2, last_activity_at = $2 WHERE id = $1", [conv.lead.id, atCairo(now, 40).toISOString()]);
    }
  }
  const cuDraft = unitDraft({ key: "CU1", type: "apartment", deal: "sale", district: "Obour", beds: 2, area: 105, price: 2000000, photos: 1, owner: "B1" });
  const cuEv = Rules.evaluate(L.composeFields({ draft: cuDraft, lang: "ar" }), { lang: "ar" });
  const cuFields = cuEv.listing || cuDraft;
  cuFields.details = { ...(cuFields.details || {}), qa_key: "CU1", cold_call_sheet_id: sheetId };
  const cuRes = await withTransaction(pool, (db) => Store.createListing(db, actors.B1, { fields: cuFields, code: null, lang: "ar" }));
  if (cuRes.listing) {
    units.CU1 = cuRes.listing;
    await pool.query("UPDATE listings SET created_at = $2, updated_at = $2, confirmed_at = $3 WHERE id = $1", [cuRes.listing.id, atCairo(now, 40).toISOString(), now.toISOString()]);
    await pool.query("INSERT INTO listing_images (agency_id, listing_id, position, url) VALUES ($1, $2, 0, 'https://example.invalid/CU1-1.jpg')", [gt.id, cuRes.listing.id]);
  }

  // Write cold-call CSV fixtures
  const ccDir = path.resolve(__dirname, "..", "..", "qa", "golden", "coldcalls");
  fs.mkdirSync(ccDir, { recursive: true });
  fs.writeFileSync(path.join(ccDir, "valid.csv"), "name,phone\nأحمد سليم,01090001001\nندى طارق,01090001002\nكريم عادل,01090001003\nمها حسن,01090001004\nرامي نبيل,01090001005\n");
  fs.writeFileSync(path.join(ccDir, "dupes.csv"), "name,phone\nمكرر 1,01288000001\nمكرر 2,01288000002\nجديد,01090001006\n");
  fs.writeFileSync(path.join(ccDir, "invalid.csv"), "name,phone\n,01090001007\nرقم قصير,0100\nحروف,abc\n");

  return { agencies: { GT: gt.id, GS: gs.id, GF: gf.id }, actors, units, leads };
}

async function retimeGolden(pool, { now = new Date() } = {}) {
  const lt = laterToday(now);
  await pool.query("UPDATE leads SET created_at = $1, assigned_at = $1, last_activity_at = $1 WHERE notes = 'qa:N'", [new Date(now.getTime() - 20 * 60000).toISOString()]);
  await pool.query("UPDATE leads SET next_follow_up_at = $1 WHERE notes IN ('qa:C', 'qa:V')", [lt.toISOString()]);
  await pool.query("UPDATE viewings SET starts_at = $1 WHERE lead_id IN (SELECT id FROM leads WHERE notes = 'qa:V')", [lt.toISOString()]);
  return { retimedAt: now.toISOString(), laterToday: lt.toISOString() };
}

async function verifyGolden(pool) {
  const { rows: [gt] } = await pool.query("SELECT id FROM agencies WHERE slug = 'golden-team'");
  if (!gt) return { ok: false, diffs: ["missing golden-team agency"] };
  const q1 = async (sql, p = [gt.id]) => (await pool.query(sql, p)).rows[0].n;
  const actual = {
    openLeads: await q1("SELECT count(*)::int AS n FROM leads WHERE agency_id = $1 AND stage NOT IN ('won','lost')"),
    unassigned: await q1("SELECT count(*)::int AS n FROM leads WHERE agency_id = $1 AND assigned_broker_id IS NULL AND stage NOT IN ('won','lost')"),
    won: await q1("SELECT count(*)::int AS n FROM leads WHERE agency_id = $1 AND stage = 'won'"),
    lost: await q1("SELECT count(*)::int AS n FROM leads WHERE agency_id = $1 AND stage = 'lost'"),
    dealsClosed: await q1("SELECT count(*)::int AS n FROM deals WHERE agency_id = $1 AND status IN ('signed','paid')"),
    dealsCancelled: await q1("SELECT count(*)::int AS n FROM deals WHERE agency_id = $1 AND status = 'cancelled'"),
    dealsOpen: await q1("SELECT count(*)::int AS n FROM deals WHERE agency_id = $1 AND status = 'pending'"),
    unitsActive: await q1("SELECT count(*)::int AS n FROM listings WHERE agency_id = $1 AND status = 'active'"),
    unitsArchived: await q1("SELECT count(*)::int AS n FROM listings WHERE agency_id = $1 AND status = 'archived'"),
    unitsSold: await q1("SELECT count(*)::int AS n FROM listings WHERE agency_id = $1 AND status = 'sold'"),
    leases: await q1("SELECT count(*)::int AS n FROM leases WHERE agency_id = $1"),
    viewings: await q1("SELECT count(*)::int AS n FROM viewings WHERE agency_id = $1"),
    requests: await q1("SELECT count(*)::int AS n FROM saved_searches WHERE agency_id = $1 AND lead_id IS NOT NULL"),
    accessRequests: await q1("SELECT count(*)::int AS n FROM unit_access_requests WHERE agency_id = $1 AND status = 'pending'"),
    nameRequests: await q1("SELECT count(*)::int AS n FROM owner_change_requests WHERE agency_id = $1 AND status = 'pending'"),
  };
  const expected = {
    openLeads: 36, unassigned: 10, won: 8, lost: 4,
    dealsClosed: 8, dealsCancelled: 1, dealsOpen: 1,
    unitsActive: 16, unitsArchived: 1, unitsSold: 1,
    leases: 3, viewings: 4, requests: 5, accessRequests: 2, nameRequests: 1,
  };
  const diffs = [];
  for (const [k, v] of Object.entries(expected)) {
    if (actual[k] !== v) diffs.push(`${k}: expected=${v} actual=${actual[k]}`);
  }
  return { ok: diffs.length === 0, diffs, actual };
}

async function writeExpected(pool, { now = new Date() } = {}) {
  const { rows: [gt] } = await pool.query("SELECT id FROM agencies WHERE slug = 'golden-team'");
  const { rows: unitRows } = await pool.query("SELECT code, details->>'qa_key' AS qa_key FROM listings WHERE agency_id = $1 AND details ? 'qa_key'", [gt.id]);
  const { rows: brokerRows } = await pool.query("SELECT id, name, role, phone_normalized FROM brokers WHERE agency_id IN (SELECT id FROM agencies WHERE slug = ANY($1::text[]))", [SLUGS]);
  const mStart = Stages.cairoMonthStart(now).toISOString();
  const [{ rows: [mLeads] }, { rows: [mDeals] }] = await Promise.all([
    pool.query("SELECT count(*)::int AS n FROM leads WHERE agency_id = $1 AND created_at >= $2 AND created_at < $3", [gt.id, mStart, now.toISOString()]),
    pool.query("SELECT count(*)::int AS n FROM deals WHERE agency_id = $1 AND status IN ('signed','paid') AND closed_at >= $2 AND closed_at < $3", [gt.id, mStart, now.toISOString()]),
  ]);
  const out = {
    generatedAt: now.toISOString(),
    monthStart: mStart,
    units: Object.fromEntries(unitRows.map((r) => [r.qa_key, r.code])),
    people: brokerRows,
    calendarMonth: { newLeads: mLeads.n, closedDeals: mDeals.n },
  };
  const dest = path.resolve(__dirname, "..", "..", "qa", "golden", "expected.json");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, JSON.stringify(out, null, 2));
  return out;
}

async function loginKey(pool, key) {
  const spec = PEOPLE.find((p) => p.key === String(key || "").toUpperCase());
  if (!spec) throw new Error(`Unknown key ${key}. Use: ${PEOPLE.map((p) => p.key).join(", ")}`);
  const { rows: [broker] } = await pool.query("SELECT * FROM brokers WHERE phone_normalized = $1", [spec.phone]);
  if (!broker) throw new Error(`Broker ${spec.key} not seeded. Run seed first.`);
  const code = await WebAuth.issueLoginCode(pool, broker);
  return { key: spec.key, role: spec.role, name: spec.name, phone: spec.phone, code, valid: "5 minutes" };
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  if (!/(localhost|127\.0\.0\.1)/.test(process.env.DATABASE_URL || "")) {
    throw new Error("Refusing to run: DATABASE_URL must point to localhost / 127.0.0.1.");
  }
  const pool = createPool();
  try {
    if (cmd === "seed") console.log(JSON.stringify(await seedGolden(pool), (k, v) => (k === "units" || k === "leads" ? Object.keys(v).length : v), 2));
    else if (cmd === "retime") console.log(JSON.stringify(await retimeGolden(pool), null, 2));
    else if (cmd === "verify") {
      const r = await verifyGolden(pool);
      console.log(r.ok ? "OK" : `FAIL:\n${r.diffs.join("\n")}`);
      if (!r.ok) process.exitCode = 1;
    } else if (cmd === "expected") console.log(JSON.stringify(await writeExpected(pool), null, 2));
    else if (cmd === "login") console.log(JSON.stringify(await loginKey(pool, arg), null, 2));
    else if (cmd === "clean") console.log(JSON.stringify(await cleanGolden(pool), null, 2));
    else console.log("Usage: seed-golden.js <seed|retime|verify|expected|login <KEY>|clean>");
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { seedGolden, retimeGolden, verifyGolden, writeExpected, cleanGolden, PEOPLE };
