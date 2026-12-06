// tests/fixtures/sharedHelperFixture.js — Executable frozen 2026-12-05 12:00 Africa/Cairo fixture for Server, Android, and Web Ask.
"use strict";

const crypto = require("crypto");

const CLOCK = new Date("2026-12-05T12:00:00+02:00");

const IDS = {
  AGENCY_A: "a0000000-0000-0000-0000-00000000000a",
  AGENCY_B: "b0000000-0000-0000-0000-00000000000b",
  ACTORS: {
    owner: "10000000-0000-0000-0000-000000000101",
    manager: "10000000-0000-0000-0000-000000000102",
    dina: "10000000-0000-0000-0000-000000000103",
    mona: "10000000-0000-0000-0000-000000000104",
    sara: "10000000-0000-0000-0000-000000000105",
    omar: "10000000-0000-0000-0000-000000000106",
    dataEntry: "10000000-0000-0000-0000-000000000107",
    otherBroker: "20000000-0000-0000-0000-000000000201"
  }
};

function cairo(isoLocal) {
  return new Date(`${isoLocal}+02:00`).toISOString();
}

async function seedSharedHelperFixture(pool) {
  await pool.query("DELETE FROM viewings; DELETE FROM lead_events; DELETE FROM lead_matches; DELETE FROM leads; DELETE FROM listings; DELETE FROM brokers; DELETE FROM agencies;");

  await pool.query(
    `INSERT INTO agencies (id, name, phone, pilot, team_style, crm_settings)
     VALUES ($1, 'Agency Alpha', '0221111111', true, 'structured', '{"brokers_see_all_leads": false}'),
            ($2, 'Agency Beta',  '0222222222', true, 'structured', '{"brokers_see_all_leads": false}')`,
    [IDS.AGENCY_A, IDS.AGENCY_B]
  );

  const brokers = [
    [IDS.ACTORS.owner, IDS.AGENCY_A, "201000000101", "owner", "Ahmed El Sayed", "ar", null],
    [IDS.ACTORS.manager, IDS.AGENCY_A, "201000000102", "manager", "Mahmoud El Sayed", "ar", null],
    [IDS.ACTORS.dina, IDS.AGENCY_A, "201000000103", "team_lead", "Dina", "ar", null],
    [IDS.ACTORS.mona, IDS.AGENCY_A, "201000000104", "broker", "Mona", "ar", IDS.ACTORS.dina],
    [IDS.ACTORS.sara, IDS.AGENCY_A, "201000000105", "broker", "Sara", "ar", IDS.ACTORS.dina],
    [IDS.ACTORS.omar, IDS.AGENCY_A, "201000000106", "broker", "Omar", "ar", null],
    [IDS.ACTORS.dataEntry, IDS.AGENCY_A, "201000000107", "data_entry", "ريم عبد العزيز", "ar", null],
    [IDS.ACTORS.otherBroker, IDS.AGENCY_B, "201000000201", "broker", "Khaled Sobhy", "ar", null]
  ];
  for (const [id, agencyId, phone, role, name, lang, tl] of brokers) {
    await pool.query(
      `INSERT INTO brokers (id, agency_id, phone_number, role, name, preferred_lang, team_lead_id, is_active, notify_prefs)
       VALUES ($1, $2, $3, $4, $5, $6, $7, true, '{"quiet":{"enabled":false}}')`,
      [id, agencyId, phone, role, name, lang, tl]
    );
  }

  const leadRows = [
    ["L-0101", 101, IDS.AGENCY_A, IDS.ACTORS.mona, IDS.ACTORS.mona, "Omar Fathy", "201100000101", "contacted", "2026-12-05T00:00:00", "2026-12-05T10:00:00", "call", "open", "2026-12-05T09:00:00", "answered"],
    ["L-0102", 102, IDS.AGENCY_A, IDS.ACTORS.mona, IDS.ACTORS.mona, "Abd El Rahman Hassan", "201100000102", "new", "2026-12-04T23:59:00", "2026-12-04T23:59:00", "call", "open", null, null],
    ["L-0103", 103, IDS.AGENCY_A, IDS.ACTORS.mona, IDS.ACTORS.mona, "Sameer Ali", "201100000103", "negotiation", "2026-12-01T09:00:00", "2026-12-05T15:00:00", "viewing", "open", "2026-12-05T10:00:00", "answered"],
    ["L-0104", 104, IDS.AGENCY_A, IDS.ACTORS.mona, IDS.ACTORS.mona, "دينا حمدي", "201100000104", "won", "2026-11-29T09:00:00", null, null, null, "2026-12-05T11:00:00", "answered"],
    ["L-0105", 105, IDS.AGENCY_A, IDS.ACTORS.sara, IDS.ACTORS.mona, "Youssef Kamal", "201100000105", "interested", "2026-12-05T08:00:00", "2026-12-05T16:00:00", "call", "open", "2026-12-05T10:00:00", "no_answer"],
    ["L-0106", 106, IDS.AGENCY_A, IDS.ACTORS.sara, IDS.ACTORS.sara, "Nour El Din Salem", "201100000106", "reservation", "2026-12-04T09:00:00", "2026-12-05T10:00:00", "viewing", "open", "2026-12-04T12:00:00", "answered"],
    ["L-0107", 107, IDS.AGENCY_A, IDS.ACTORS.omar, IDS.ACTORS.omar, "Sameer Ali", "201100000107", "lost", "2026-12-05T09:00:00", null, null, null, "2026-12-05T09:15:00", "answered"],
    ["L-0108", 108, IDS.AGENCY_A, null, null, "Salma Nader", "201100000108", "new", "2026-12-05T10:00:00", null, null, null, null, null],
    ["L-0109", 109, IDS.AGENCY_A, IDS.ACTORS.mona, IDS.ACTORS.mona, "Mariam Farouk", "201100000109", "viewing", "2026-11-28T09:00:00", "2026-12-05T13:00:00", "call", "open", "2026-11-28T11:00:00", "answered"],
    ["L-0110", 110, IDS.AGENCY_A, IDS.ACTORS.sara, IDS.ACTORS.sara, "Mostafa Atef", "201100000110", "future_opportunity", "2026-11-27T09:00:00", null, null, null, "2026-11-27T11:00:00", "answered"],
    ["L-0111", 111, IDS.AGENCY_A, IDS.ACTORS.omar, IDS.ACTORS.omar, "محمود شريف", "201100000111", "junk", "2026-11-26T09:00:00", null, null, null, "2026-11-26T11:00:00", "no_answer"],
    ["L-0901", 901, IDS.AGENCY_B, IDS.ACTORS.otherBroker, IDS.ACTORS.otherBroker, "Tarek Hamdy", "201200000901", "new", "2026-12-05T08:00:00", null, null, null, null, null]
  ];

  const leads = {};
  for (const [label, ref, agencyId, assignee, creator, name, phone, stage, created, nextFu, fuKind, fuStatus, lastContact, callOut] of leadRows) {
    const e164 = phone.startsWith("+") ? phone : `+${phone}`;
    const { rows } = await pool.query(
      `INSERT INTO leads (agency_id, ref, assigned_broker_id, created_by_broker_id, name, phone_e164, phones, lawful_basis, stage, lost_reason, created_at, next_follow_up_at, follow_up_kind, follow_up_status, last_contact_at, last_call_outcome)
       VALUES ($1, $2, $3, $4, $5, $6, ARRAY[$6], 'consent', $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING *`,
      [agencyId, ref, assignee, creator, name, e164, stage, stage === "lost" ? "price" : null, cairo(created), nextFu ? cairo(nextFu) : null, fuKind, fuStatus, lastContact ? cairo(lastContact) : null, callOut]
    );
    leads[label] = rows[0];
  }

  // Historical stage, call, and follow-up completion events
  const events = [
    [IDS.AGENCY_A, leads["L-0101"].id, IDS.ACTORS.mona, "contacted", { outcome: "answered" }, "2026-12-05T09:00:00"],
    [IDS.AGENCY_A, leads["L-0105"].id, IDS.ACTORS.sara, "contacted", { outcome: "no_answer" }, "2026-12-05T09:00:00"],
    [IDS.AGENCY_A, leads["L-0105"].id, IDS.ACTORS.sara, "contacted", { outcome: "no_answer" }, "2026-12-05T10:00:00"],
    [IDS.AGENCY_A, leads["L-0103"].id, IDS.ACTORS.mona, "stage", { to: "negotiation", fixture_id: "NEG-01" }, "2026-12-05T09:00:00"],
    [IDS.AGENCY_A, leads["L-0103"].id, IDS.ACTORS.mona, "stage", { to: "negotiation", fixture_id: "NEG-02" }, "2026-12-05T10:00:00"],
    [IDS.AGENCY_A, leads["L-0104"].id, IDS.ACTORS.mona, "stage", { to: "negotiation", fixture_id: "NEG-03" }, "2026-12-05T08:00:00"],
    [IDS.AGENCY_A, leads["L-0104"].id, IDS.ACTORS.mona, "stage", { to: "won" }, "2026-12-05T11:00:00"],
    [IDS.AGENCY_A, leads["L-0107"].id, IDS.ACTORS.omar, "stage", { to: "lost" }, "2026-12-05T09:30:00"],
    [IDS.AGENCY_A, leads["L-0101"].id, IDS.ACTORS.mona, "follow_up_done", { fixture_id: "FUD-01" }, "2026-12-05T09:30:00"],
    [IDS.AGENCY_A, leads["L-0101"].id, IDS.ACTORS.mona, "follow_up_done", { fixture_id: "FUD-02" }, "2026-12-05T09:45:00"]
  ];
  for (const [agencyId, leadId, brokerId, kind, data, at] of events) {
    await pool.query(
      "INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at) VALUES ($1, $2, $3, $4, $5::jsonb, $6)",
      [agencyId, leadId, brokerId, kind, JSON.stringify(data), cairo(at)]
    );
  }

  // Viewings V-01..V-04 + completion VC-01
  const viewingRows = [
    ["V-01", IDS.AGENCY_A, leads["L-0103"].id, IDS.ACTORS.mona, "2026-12-05T15:00:00", "confirmed", "2026-12-05T09:00:00"],
    ["V-02", IDS.AGENCY_A, leads["L-0106"].id, IDS.ACTORS.sara, "2026-12-05T10:00:00", "confirmed", "2026-12-05T08:00:00"],
    ["V-03", IDS.AGENCY_A, leads["L-0105"].id, IDS.ACTORS.sara, "2026-12-04T15:00:00", "confirmed", "2026-12-04T10:00:00"],
    ["V-04", IDS.AGENCY_A, leads["L-0110"].id, IDS.ACTORS.sara, "2026-12-05T17:00:00", "proposed", "2026-12-05T11:00:00"]
  ];
  const viewings = {};
  for (const [ref, agencyId, leadId, brokerId, startsAt, status, createdAt] of viewingRows) {
    const tokenHash = crypto.createHash("sha256").update(ref).digest("hex");
    const { rows } = await pool.query(
      `INSERT INTO viewings (agency_id, lead_id, broker_id, starts_at, status, token_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [agencyId, leadId, brokerId, cairo(startsAt), status, tokenHash, cairo(createdAt)]
    );
    viewings[ref] = rows[0];
  }
  await pool.query(
    "INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at) VALUES ($1, $2, $3, 'follow_up_done', $4::jsonb, $5)",
    [IDS.AGENCY_A, leads["L-0105"].id, IDS.ACTORS.sara, JSON.stringify({ kind: "viewing", fixture_id: "VC-01", viewing_id: viewings["V-03"].id }), cairo("2026-12-05T10:30:00")]
  );

  // Units U-0101, U-0102, U-0901
  const unitRows = [
    ["U-0101", IDS.AGENCY_A, IDS.ACTORS.mona, "شقة 3 أوض في زايد", 3, 5000000],
    ["U-0102", IDS.AGENCY_A, IDS.ACTORS.mona, "شقة 2 أوض في زايد", 2, 3500000],
    ["U-0901", IDS.AGENCY_B, IDS.ACTORS.otherBroker, "شقة 3 أوض في زايد", 3, 5000000]
  ];
  const units = {};
  for (const [code, agencyId, brokerId, title, bedrooms, price] of unitRows) {
    const { rows } = await pool.query(
      `INSERT INTO listings (agency_id, broker_id, code, title, property_type, listing_type, bedrooms, price_value, area_value, compound, status)
       VALUES ($1, $2, $3, $4, 'apartment', 'sale', $5, $6, 150, 'Sheikh Zayed', 'active') RETURNING *`,
      [agencyId, brokerId, code, title, bedrooms, price]
    );
    units[code] = rows[0];
  }

  async function withQueueOverlay() {
    const extra = [
      ["L-0121", 121, IDS.ACTORS.mona, "2026-12-04T11:00:00"],
      ["L-0122", 122, IDS.ACTORS.sara, "2026-12-05T11:10:00"]
    ];
    for (const [label, ref, assignee, created] of extra) {
      const { rows } = await pool.query(
        `INSERT INTO leads (agency_id, ref, assigned_broker_id, created_by_broker_id, name, phone_e164, phones, lawful_basis, stage, created_at)
         VALUES ($1, $2, $3, $3, $4, $5, ARRAY[$5], 'consent', 'new', $6) RETURNING *`,
        [IDS.AGENCY_A, ref, assignee, `Overlay ${label}`, `+201100000${ref}`, cairo(created)]
      );
      leads[label] = rows[0];
    }
    return leads;
  }

  return { clock: CLOCK, ids: IDS, leads, viewings, units, withQueueOverlay };
}

module.exports = { CLOCK, IDS, cairo, seedSharedHelperFixture };
