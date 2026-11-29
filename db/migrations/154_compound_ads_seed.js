// 154: loads the WehdatHub compound ad library (db/data/compound-ads-2026-11-28.json, cleaned from the v8 master seed export by
// scripts/clean-compound-ads.js) into compound_ad_texts. A row is matched to its compound by map_places id, then by name (English,
// then Arabic). Rows already in the table are left alone (the owner's edits win), so re-running is safe. Compounds that are not on
// the map yet are skipped and logged; a later location import adds them.
"use strict";

const data = require("../data/compound-ads-2026-11-28.json");
const { placeKey } = require("../../domain/mapPlaces");

async function up(client) {
  let added = 0;
  const missing = [];
  for (const c of data.compounds) {
    const keys = [placeKey(c.name_en), placeKey(c.name_ar)].filter(Boolean);
    const { rows } = await client.query(
      `SELECT id FROM map_places WHERE id::text = $1 OR name_key = ANY($2::text[])
       ORDER BY (id::text = $1) DESC, (name_key = $3) DESC LIMIT 1`,
      [c.id, keys, keys[0] || null]
    );
    if (!rows[0]) {
      missing.push(c.slug);
      continue;
    }
    const r = await client.query(
      `INSERT INTO compound_ad_texts (place_id, short_en, short_ar, long_en, long_ar, developer_ar, district_en, district_ar, hashtags, ad_ready, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb) ON CONFLICT (place_id) DO NOTHING`,
      [rows[0].id, c.short_en, c.short_ar, c.long_en, c.long_ar, c.developer_ar, c.district_en, c.district_ar, c.hashtags, c.ad_ready, JSON.stringify({ ...c.source, slug: c.slug, file: "compound-ads-2026-11-28" })]
    );
    added += r.rowCount;
  }
  console.log(`[MIGRATE] 154 compound ads: ${added} added, ${missing.length} not on the map${missing.length ? ` (${missing.slice(0, 20).join(", ")}${missing.length > 20 ? ", …" : ""})` : ""}`);
}

module.exports = { up };
