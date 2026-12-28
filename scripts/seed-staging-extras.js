// scripts/seed-staging-extras.js — What the large Aqar Prime set does not hold, so no staging screen opens empty: a busy today,
// saved searches and client requests, alerts, sent links with client answers, leases, website enquiries, the review list,
// requests waiting for the manager, price sheets and some usage. Run by lib/staging.js after seedLarge, around the same day.
"use strict";

const crypto = require("crypto");
const Seed = require("./seed-aqar-prime");
const { sanitizeFilters } = require("../domain/searchLink");

const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

const SEARCHES = [
  ["New Cairo apartments under 8M", { listing_type: "sale", property_types: ["apartment"], place_terms: ["New Cairo"], price_max: 8000000 }],
  ["فيلات الشيخ زايد", { listing_type: "sale", property_types: ["villa"], place_terms: ["Sheikh Zayed"] }],
  ["Furnished rentals in Nasr City", { listing_type: "rent", place_terms: ["Nasr City"] }],
  ["شاليهات الساحل الشمالي", { property_types: ["chalet"], place_terms: ["North Coast"] }]
];
const TENANTS = ["Nourhan Abd El Moneim", "عبد الرحمن إبراهيم الدسوقي", "Mariam Salah El Din", "حسام أيمن البنا", "Ziad Tarek Shalaby", "رضوى هاني عطية", "Abu Bakr Sherif Kandil", "دينا ماجد الألفي"];
const ENQUIRIES = [["Property Finder", "Youssef Amer Tawfik"], ["Bayut", "هبة محمود الخولي"], ["Dubizzle", "Omar Fathy Ghanem"], ["Nawy", "سلمى كريم المصري"], ["Property Finder", "Malak Wael Eissa"]];
const NOTES = ["Forwarded from the client: looking for 3 bedrooms near a school, budget around 6 million.", "المالك بيقول السعر نزل ٢٠٠ ألف، محتاج يتحدث في السيستم.", "New unit from a friend: duplex in Mivida, 240 m, ask for photos.", "عميل عايز معاينة يوم الخميس بعد الضهر في زايد."];

async function seedExtras(pool, agencyId, { now = new Date(), selfPhones = [] } = {}) {
  const q = async (sql, args = []) => (await pool.query(sql, args)).rows;
  const self = (await q("SELECT * FROM brokers WHERE agency_id = $1 AND phone_normalized = $2", [agencyId, selfPhones[0]]))[0];
  if (!self) return;
  const manager = (await q("SELECT * FROM brokers WHERE agency_id = $1 AND role = 'manager' AND id <> $2 ORDER BY created_at LIMIT 1", [agencyId, self.id]))[0] || self;
  const units = await q("SELECT id, listing_type FROM listings WHERE agency_id = $1 AND status = 'active' ORDER BY code_norm", [agencyId]);
  const mine = await q("SELECT id, assigned_broker_id FROM leads WHERE agency_id = $1 AND assigned_broker_id = $2 AND stage NOT IN ('won','lost','junk') ORDER BY ref", [agencyId, self.id]);
  const others = await q("SELECT id, assigned_broker_id FROM leads WHERE agency_id = $1 AND assigned_broker_id <> $2 AND stage NOT IN ('won','lost','junk') ORDER BY ref LIMIT 24", [agencyId, self.id]);
  const ago = (days, hour = 10) => Seed.cairoAt(now, days, hour);

  // Today: calls due through the day, and showings for this account and for others.
  for (const [i, l] of [...mine.slice(0, 8), ...others].entries()) {
    await pool.query("UPDATE leads SET next_follow_up_at = $2, follow_up_kind = 'call', follow_up_status = 'open' WHERE id = $1", [l.id, ago(0, 9 + (i % 11))]);
  }
  for (const [i, l] of [...mine.slice(-6), ...others.slice(-8)].entries()) {
    await pool.query("INSERT INTO viewings (agency_id, lead_id, broker_id, starts_at, status, token_hash) VALUES ($1,$2,$3,$4,$5,$6)", [agencyId, l.id, l.assigned_broker_id, ago(0, 11 + (i % 8)), i % 3 ? "confirmed" : "proposed", `staging-today-${i}-${l.id}`]);
  }

  // Cold calls today, on rows nobody has called yet.
  const ColdCalls = require("../services/coldCalls");
  const rows = await q("SELECT id, version, assigned_broker_id FROM cold_call_rows WHERE agency_id = $1 AND status = 'unworked' AND assigned_broker_id IS NOT NULL ORDER BY assigned_broker_id = $2 DESC, row_num LIMIT 12", [agencyId, self.id]);
  for (const [i, r] of rows.entries()) {
    const who = (await q("SELECT * FROM brokers WHERE id = $1", [r.assigned_broker_id]))[0];
    await ColdCalls.updateRowStatus(pool, who, r.id, { status: i % 2 ? "no_answer" : "not_interested", version: r.version }, { now: new Date(now.getTime() - (i + 1) * 60000) });
  }

  // Saved searches, and the same kind of thing kept for a client.
  for (const broker of new Set([self, manager])) {
    for (const [name, filters] of SEARCHES) {
      await pool.query("INSERT INTO saved_searches (agency_id, broker_id, name, filters, last_run_at) VALUES ($1,$2,$3,$4::jsonb,$5)", [agencyId, broker.id, name, JSON.stringify(sanitizeFilters(filters)), now]);
    }
  }
  for (const [i, l] of [...mine.slice(0, 4), ...others.slice(0, 4)].entries()) {
    const [name, filters] = SEARCHES[i % SEARCHES.length];
    await pool.query("INSERT INTO saved_searches (agency_id, broker_id, lead_id, name, filters, is_client_request, last_run_at) VALUES ($1,$2,$3,$4,$5::jsonb,true,$6)", [agencyId, l.assigned_broker_id, l.id, name, JSON.stringify(sanitizeFilters(filters)), now]);
  }

  // Alerts in the bell, read and unread.
  for (const broker of new Set([self, manager])) {
    for (const [i, [kind, title, body]] of [["new_lead", "New lead for you", "Call within the hour."], ["follow_up", "Follow-up due", "A call is due today."], ["viewing", "Showing today", "Confirm the time with the client."], ["match", "New matching unit", "A unit fits a client request."]].entries()) {
      const lead = mine[i % Math.max(1, mine.length)];
      await pool.query("INSERT INTO notifications (agency_id, broker_id, kind, dedupe_key, title, body, url, lead_id, channel, status, created_at, read_at) VALUES ($1,$2,$3,$4,$5,$6,'/app/leads',$7,'inbox','sent',$8,$9)", [agencyId, broker.id, kind, `staging-${i}`, title, body, lead?.id || null, new Date(now.getTime() - (i + 1) * 3600000), i > 1 ? now : null]);
    }
  }

  // Sent links, opened, with the client's answers and per-open device logs.
  const devices = ["iphone", "android", "mac", "windows"];
  for (const [i, l] of [...mine.slice(0, 6), ...others.slice(0, 4)].entries()) {
    const unit = units[(i * 7) % units.length];
    const hash = sha(`staging-link-${i}-${now.getTime()}`);
    const opens = (i % 4) + 1;
    const lastAt = ago(i % 9, 9);
    const firstAt = new Date(lastAt.getTime() - (opens - 1) * 2 * 3600000);
    await pool.query("INSERT INTO share_links (token_hash, agency_id, listing_id, broker_id, channel, lang, created_at, open_count, first_opened_at, last_opened_at, lead_id, source) VALUES ($1,$2,$3,$4,'whatsapp',$5,$6,$7,$8,$9,$10,'lead')", [hash, agencyId, unit.id, l.assigned_broker_id, i % 2 ? "en" : "ar", ago(i % 9 + 1), opens, firstAt, lastAt, l.id]);
    for (let k = 0; k < opens; k++) {
      const slot = k >= 2 ? 1 : 0; // a third open comes from a second device
      await pool.query("INSERT INTO share_link_opens (token_hash, opened_at, device, visitor) VALUES ($1,$2,$3,$4)", [hash, new Date(firstAt.getTime() + k * 2 * 3600000), devices[(i + slot) % devices.length], sha(`staging-visitor-${i}-${slot}`)]);
    }
  }

  // Shortlists (two or three units side by side) with what the client said about each.
  for (const [i, l] of [...mine.slice(0, 3), ...others.slice(0, 2)].entries()) {
    const picks = [0, 1, 2].map((k) => units[(i * 11 + k * 5) % units.length].id);
    const hash = sha(`staging-shortlist-${i}-${now.getTime()}`);
    await pool.query("INSERT INTO compare_links (token_hash, agency_id, broker_id, listing_ids, lang, created_at, open_count, last_opened_at, lead_id) VALUES ($1,$2,$3,$4::uuid[],$5,$6,2,$7,$8)", [hash, agencyId, l.assigned_broker_id, picks, i % 2 ? "en" : "ar", ago(i + 2), ago(i + 1, 9), l.id]);
    for (const [k, answer] of ["like", "no", "viewing"].entries()) {
      await pool.query("INSERT INTO shortlist_answers (token_hash, agency_id, listing_id, answer, reason) VALUES ($1,$2,$3,$4,$5)", [hash, agencyId, picks[k], answer, answer === "no" ? "price" : null]);
    }
  }

  // Leases: one over, some ending soon, the rest running.
  for (const [i, unit] of units.filter((u) => u.listing_type === "rent").slice(0, TENANTS.length).entries()) {
    const start = new Date(now.getTime() - [370, 355, 340, 330, 200, 120, 60, 10][i] * 86400000).toISOString().slice(0, 10);
    await pool.query("INSERT INTO leases (agency_id, listing_id, broker_id, tenant_name, start_date, months, rent, increase_pct, remind) VALUES ($1,$2,$3,$4,$5,12,$6,10,true) ON CONFLICT (listing_id) DO NOTHING", [agencyId, unit.id, self.id, TENANTS[i], start, 15000 + i * 2500]);
  }

  for (const [i, [portal, client]] of ENQUIRIES.entries()) {
    await pool.query("INSERT INTO portal_enquiries (agency_id, portal, client_name, link, listing_no, created_by_broker_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [agencyId, portal, client, `https://example.com/listing/${10400 + i}`, String(10400 + i), manager.id, ago(i, 9)]);
  }
  for (const [i, body] of NOTES.entries()) {
    await pool.query("INSERT INTO review_items (agency_id, broker_id, body, created_at) VALUES ($1,$2,$3,$4)", [agencyId, i < 2 ? self.id : manager.id, body, ago(i, 9)]);
  }
  for (const [i, l] of [...mine.slice(0, 2), ...others.slice(0, 2)].entries()) {
    await pool.query("INSERT INTO lead_requests (agency_id, lead_id, broker_id, to_role, note, created_at) VALUES ($1,$2,$3,$4,$5,$6)", [agencyId, l.id, l.assigned_broker_id, i % 2 ? "owner" : "manager", i % 2 ? "The client asks for a bigger discount. Can we offer it?" : "محتاج مساعدة في التفاوض مع العميل ده.", ago(i, 9)]);
  }
  for (const [i, unit] of units.slice(0, 4).entries()) {
    await pool.query("INSERT INTO unit_access_requests (agency_id, listing_id, broker_id) VALUES ($1,$2,$3)", [agencyId, unit.id, i < 2 ? self.id : others[i]?.assigned_broker_id || self.id]);
  }
  for (const [i, p] of (await q("SELECT id FROM projects WHERE agency_id = $1 ORDER BY name LIMIT 2", [agencyId])).entries()) {
    await pool.query("INSERT INTO price_sheets (agency_id, project_id, uploaded_by, file_name, status, applied_at) VALUES ($1,$2,$3,$4,'applied',$5)", [agencyId, p.id, manager.id, `price-list-${i + 1}.xlsx`, ago(i + 3)]);
  }
  for (let i = 0; i < 40; i++) {
    await pool.query("INSERT INTO usage_events (agency_id, broker_id, channel, event, created_at) VALUES ($1,$2,$3,$4,$5)", [agencyId, i % 3 ? self.id : manager.id, i % 2 ? "web" : "app", i % 4 ? "call_tap" : "whatsapp_tap", ago(i % 14, 9)]);
  }
}

module.exports = { seedExtras };
