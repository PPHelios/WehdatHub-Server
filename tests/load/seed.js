// tests/load/seed.js — Load test only: builds the test database (schema, every migration) and fills it with agencies sized like
// launch customers, then signs every broker in and writes their sessions for k6 (OUT, default /out/users.json).
// SCALE=1 is the full set: 250 agencies, about 1,450 brokers, 195,000 units, 195,000 leads and 6 months of activity.
// Usage (inside the app image): node /load/seed.js   with DATABASE_URL, SCALE and OUT set.
"use strict";

const fs = require("fs");
const APP = process.env.LOAD_APP_DIR || "/app";
const { Pool } = require(`${APP}/node_modules/pg`);
const { runMigrations } = require(`${APP}/lib/migrate`);
const WebAuth = require(`${APP}/lib/webAuth`);

const SCALE = Number(process.env.SCALE || 1);
const OUT = process.env.OUT || "/out/users.json";
// Plan, agencies at SCALE=1, brokers, units and leads per agency (the load test plan's mix).
const MIX = [
  { plan: "solo", agencies: 100, brokers: 1, units: 150, leads: 100 },
  { plan: "team", agencies: 100, brokers: 5, units: 600, leads: 500 },
  { plan: "office", agencies: 40, brokers: 15, units: 2000, leads: 1500 },
  { plan: "agency", agencies: 10, brokers: 25, units: 4000, leads: 2500 }
];

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
const q = (sql, params) => pool.query(sql, params);
const step = async (label, fn) => {
  const t = Date.now();
  const out = await fn();
  console.log(`[seed] ${label}: ${((Date.now() - t) / 1000).toFixed(1)} s`);
  return out;
};

async function main() {
  const fresh = !(await q("SELECT to_regclass('public.agencies') AS t")).rows[0].t;
  if (fresh) await step("schema", () => q(fs.readFileSync(`${APP}/db/schema.sql`, "utf8")));
  await step("migrations", () => runMigrations(pool));
  await q("CREATE EXTENSION IF NOT EXISTS pg_stat_statements").catch((e) => console.log(`[seed] pg_stat_statements off: ${e.message}`));

  const rows = [];
  for (const m of MIX) for (let i = 0; i < Math.max(1, Math.round(m.agencies * SCALE)); i++) rows.push({ ...m, n: rows.length + 1 });
  await q("DROP TABLE IF EXISTS lt_agencies");
  await q("CREATE TABLE lt_agencies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), n int UNIQUE, plan text, brokers int, units int, leads int)");
  await q(
    "INSERT INTO lt_agencies (n, plan, brokers, units, leads) SELECT * FROM unnest($1::int[], $2::text[], $3::int[], $4::int[], $5::int[])",
    [rows.map((r) => r.n), rows.map((r) => r.plan), rows.map((r) => r.brokers), rows.map((r) => r.units), rows.map((r) => r.leads)]
  );

  await q("SET session_replication_role = replica"); // no triggers during the bulk load; counters are set below
  await step("agencies", () =>
    q(`INSERT INTO agencies (id, name, slug, phone, plan, paid_until, pilot, created_at)
       SELECT id, 'Load Agency ' || n, 'load-agency-' || n, '02' || (40000000 + n)::text, plan, NOW() + interval '1 year', false, NOW() - interval '200 days'
         FROM lt_agencies`)
  );
  await step("brokers", () =>
    q(`INSERT INTO brokers (agency_id, phone_number, name, role, is_active, preferred_lang, notify_prefs, telegram_user_id, telegram_chat_id)
       SELECT a.id, '2012' || lpad((a.n * 100 + g)::text, 8, '0'), 'Load ' || a.n || '-' || g,
              CASE WHEN g = 1 THEN 'owner' WHEN g = 2 AND a.brokers >= 5 THEN 'manager' ELSE 'broker' END,
              true, 'ar', '{"quiet":{"enabled":false}}'::jsonb, 800000000 + a.n * 100 + g, 800000000 + a.n * 100 + g
         FROM lt_agencies a CROSS JOIN LATERAL generate_series(1, a.brokers) g`)
  );
  await q(`INSERT INTO map_places (name_key, name_en, name_ar, lat, lng, approved) VALUES ('hyde park', 'Hyde Park', 'هايد بارك', 29.98, 31.55, true)
           ON CONFLICT (name_key) DO UPDATE SET approved = true`);
  const team = `WITH b AS (SELECT agency_id, array_agg(id ORDER BY phone_number) ids FROM brokers GROUP BY agency_id)`;
  await step("units", () =>
    q(`${team}
       INSERT INTO listings (code, agency_id, broker_id, title, property_type, listing_type, market, price_value, area_value, bedrooms, compound, compound_key,
                             search_text_normalized, status, details, confirmed_at, created_at, updated_at)
       SELECT 'L' || a.n || '-' || g, a.id, b.ids[1 + g % a.brokers], 'unit ' || g,
              (ARRAY['apartment','apartment','apartment','villa','duplex','studio','office'])[1 + g % 7],
              CASE WHEN g % 3 = 0 THEN 'rent' ELSE 'sale' END, CASE WHEN g % 4 = 0 THEN 'primary' ELSE 'resale' END,
              CASE WHEN g % 3 = 0 THEN 8000 + g % 40 * 1000 ELSE 1000000 + g * 90 END, 80 + g % 300, 1 + g % 5,
              'Compound ' || (g % 50), 'compound_' || (g % 50), 'unit ' || g || ' compound ' || (g % 50) || ' شقة غرف',
              CASE WHEN g % 10 = 0 THEN 'sold' ELSE 'active' END, '{}'::jsonb,
              NOW() - (g % 180 || ' days')::interval, NOW() - (g % 180 || ' days')::interval, NOW() - (g % 180 || ' days')::interval
         FROM lt_agencies a JOIN b ON b.agency_id = a.id CROSS JOIN LATERAL generate_series(1, a.units) g`)
  );
  await step("photos", () =>
    q(`INSERT INTO listing_images (listing_id, agency_id, position, url)
       SELECT l.id, l.agency_id, p, 'load/' || l.agency_id || '/' || l.code || '-' || p || '.jpg'
         FROM listings l CROSS JOIN generate_series(0, 2) p
        WHERE l.code ~ '^L[0-9]+-[0-9]+$' AND split_part(l.code, '-', 2)::int <= 40`)
  );
  await step("leads", () =>
    q(`${team}
       INSERT INTO leads (agency_id, ref, assigned_broker_id, created_by_broker_id, name, phone_e164, phones, lawful_basis, stage, source,
                          created_at, updated_at, last_activity_at, next_follow_up_at, follow_up_kind, follow_up_status)
       SELECT a.id, g, b.ids[1 + g % a.brokers], b.ids[1], 'Client ' || g, '+2011' || lpad((a.n * 100000 + g)::text, 8, '0'),
              ARRAY['+2011' || lpad((a.n * 100000 + g)::text, 8, '0')], 'consent',
              (ARRAY['new','contacted','interested','viewing','negotiation','won'])[1 + g % 6], (ARRAY['facebook','referral','walk_in'])[1 + g % 3],
              NOW() - (g % 180 || ' days')::interval, NOW() - (g % 90 || ' days')::interval, NOW() - (g % 90 || ' days')::interval,
              CASE WHEN g % 5 = 0 THEN NOW() + ((g % 15 - 7) || ' days')::interval END,
              CASE WHEN g % 5 = 0 THEN 'call' END, CASE WHEN g % 5 = 0 THEN 'open' END
         FROM lt_agencies a JOIN b ON b.agency_id = a.id CROSS JOIN LATERAL generate_series(1, a.leads) g`)
  );
  await q("UPDATE agencies ag SET lead_ref_seq = a.leads FROM lt_agencies a WHERE ag.id = a.id");
  await step("lead activity", () =>
    q(`INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at)
       SELECT l.agency_id, l.id, COALESCE(l.assigned_broker_id, l.created_by_broker_id),
              CASE WHEN e = 1 THEN 'contacted' ELSE 'note' END,
              CASE WHEN e = 1 THEN '{}'::jsonb ELSE jsonb_build_object('text', 'كلمته وهيرد عليا ' || e) END,
              l.created_at + (e || ' days')::interval
         FROM leads l CROSS JOIN generate_series(1, 3) e
        WHERE l.agency_id IN (SELECT id FROM lt_agencies)`)
  );
  // Every 8th lead has a showing (past and coming), every 12th one it already attended.
  await step("viewings", () =>
    q(`INSERT INTO viewings (agency_id, lead_id, broker_id, listing_id, starts_at, token_hash, status, created_at)
       SELECT l.agency_id, l.id, l.assigned_broker_id, u.id, date_trunc('hour', NOW()) + ((l.ref % 41 - 20) * 5 || ' hours')::interval, md5(l.id::text || k),
              CASE WHEN k = 2 THEN 'attended' ELSE (ARRAY['proposed','confirmed','reschedule'])[1 + l.ref % 3] END, NOW() - ((l.ref % 20 + 5) || ' days')::interval
         FROM leads l CROSS JOIN generate_series(1, 2) k
         LEFT JOIN listings u ON u.agency_id = l.agency_id AND u.code = 'L' || (SELECT n FROM lt_agencies a WHERE a.id = l.agency_id) || '-1'
        WHERE l.agency_id IN (SELECT id FROM lt_agencies) AND l.ref % CASE WHEN k = 1 THEN 8 ELSE 12 END = 0`)
  );
  // One saved request for every 5th lead, so the match sweep has work whenever a unit is added.
  await step("client requests", () =>
    q(`INSERT INTO saved_searches (agency_id, broker_id, lead_id, name, filters, alerts_enabled, is_client_request, created_at)
       SELECT l.agency_id, COALESCE(l.assigned_broker_id, l.created_by_broker_id), l.id, 'Request ' || l.ref,
              jsonb_build_object('listing_type', 'sale', 'property_types', jsonb_build_array('apartment'), 'price_max', 2000000 + l.ref % 9 * 1000000,
                                 'places', jsonb_build_array(jsonb_build_object('kind', 'compound', 'key', CASE WHEN l.ref % 2 = 0 THEN 'hyde_park' ELSE 'compound_' || (l.ref % 50) END))),
              true, true, l.created_at
         FROM leads l WHERE l.agency_id IN (SELECT id FROM lt_agencies) AND l.ref % 5 = 0`)
  );
  await step("AI history (6 months)", () =>
    q(`INSERT INTO operation_logs (agency_id, broker_id, operation_type, status, model_used, gemini_ms, metadata, created_at)
       SELECT b.agency_id, b.id, (ARRAY['listing_extraction','search_parse','audio_transcription'])[1 + d % 3], 'success', 'gemini-3.6-flash', 1800, '{}'::jsonb,
              date_trunc('month', NOW()) - (d || ' hours')::interval * 12 - interval '1 hour'
         FROM brokers b CROSS JOIN generate_series(1, 360) d
        WHERE b.agency_id IN (SELECT id FROM lt_agencies)`)
  );
  await q("SET session_replication_role = DEFAULT");
  await step("analyze", () => q("ANALYZE"));

  const brokers = (await q(`SELECT b.id, b.agency_id, b.role, b.telegram_user_id AS tg, a.units, a.leads, a.n
                              FROM brokers b JOIN lt_agencies a ON a.id = b.agency_id ORDER BY a.n, b.phone_number`)).rows;
  const pick = (max, k, seed) => Array.from({ length: Math.min(k, max) }, (_, i) => 1 + ((seed * 7919 + i * 104729) % max));
  const users = await step("sessions", async () => {
    const out = [];
    for (const [i, b] of brokers.entries()) {
      const s = await WebAuth.createSession(pool, { id: b.id, agency_id: b.agency_id }, { userAgent: "k6 load test" });
      out.push({
        sid: s.sid, csrf: s.csrf, tg: Number(b.tg), role: b.role,
        units: pick(Math.min(b.units, 40), 10, i).map((g) => `L${b.n}-${g % 10 === 0 ? g - 1 : g}`), // no sold units (every 10th) // the first 40 units of each agency have photos
        leads: pick(b.leads, 10, i)
      });
    }
    return out;
  });
  fs.writeFileSync(OUT, JSON.stringify(users));
  const c = (await q(`SELECT (SELECT count(*) FROM lt_agencies)::int agencies, (SELECT count(*) FROM brokers)::int brokers,
                             (SELECT count(*) FROM listings)::int units, (SELECT count(*) FROM leads)::int leads,
                             (SELECT count(*) FROM lead_events)::int lead_events, pg_size_pretty(pg_database_size(current_database())) db_size`)).rows[0];
  console.log(`[seed] done: ${JSON.stringify(c)}`);
  await pool.end();
}

main().catch(async (err) => {
  console.error(`[seed] failed: ${err.message}${err.detail ? ` (${err.detail})` : ""}${err.where ? ` at ${err.where.split("\n")[0]}` : ""}`);
  await pool.end().catch(() => {});
  process.exit(1);
});
