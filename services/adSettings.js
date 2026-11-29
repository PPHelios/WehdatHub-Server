// services/adSettings.js — An agency's ad settings (agencies.ad_settings, docs/plans/ad-studio.md): the logo's corner, size and
// opacity on ad photos (lib/watermark.js) and the ad style (block order and on/off, intro, outro, bio, extra hashtags) that
// domain/adText.js reads. Only the agency's owner or managers save; the two parts are saved separately and merged.
"use strict";

const AdText = require("../domain/adText");
const Watermark = require("../lib/watermark");
const { parseHashtags } = require("./compoundAds");
const { isManager } = require("../lib/authz");
const UsageLog = require("../lib/usageLog");

// bio: one line on Facebook/Instagram; about: the longer "About us" paragraph on Dubizzle and portals.
const TEXTS = { intro_ar: 300, intro_en: 300, outro_ar: 300, outro_en: 300, bio_ar: 120, bio_en: 120, about_ar: 600, about_en: 600 };
// The unit's facts are the ad: always on.
const FIXED_BLOCKS = ["unit"];

const clean = (v) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").trim() || null;

async function get(pool, agencyId) {
  const { rows } = await pool.query("SELECT ad_settings FROM agencies WHERE id = $1", [agencyId]);
  return rows[0]?.ad_settings || {};
}

/** The blocks in use, in order: [{ key, on }] for every block (the saved order first, then the rest switched off). */
function blocksOf(settings = {}) {
  const saved = Array.isArray(settings.blocks) && settings.blocks.length ? settings.blocks.filter((b) => AdText.DEFAULT_BLOCKS.includes(b)) : AdText.DEFAULT_BLOCKS;
  return [...saved.map((key) => ({ key, on: true })), ...AdText.DEFAULT_BLOCKS.filter((b) => !saved.includes(b)).map((key) => ({ key, on: false }))];
}

/** Form → { position, size, opacity }: unknown values fall back to the defaults; opacity is a percentage 30–100. */
function readLogo(input = {}) {
  return Watermark.logoStyle({ logo: { position: input.position, size: input.size, opacity: Number(input.opacity) / 100 } });
}

/** Form → { ok, style } | { error: 'too_long', field, style }. Blocks: on_<key> checkboxes, pos_<key> numbers (the order). */
function readStyle(input = {}) {
  const style = {};
  const at = (b) => {
    const n = Number(input[`pos_${b}`]);
    return Number.isFinite(n) ? n : 100 + AdText.DEFAULT_BLOCKS.indexOf(b);
  };
  style.blocks = AdText.DEFAULT_BLOCKS.filter((b) => FIXED_BLOCKS.includes(b) || ["1", "on", "true"].includes(String(input[`on_${b}`])))
    .sort((a, b) => at(a) - at(b) || AdText.DEFAULT_BLOCKS.indexOf(a) - AdText.DEFAULT_BLOCKS.indexOf(b));
  style.hashtags = parseHashtags(input.hashtags);
  for (const [f, max] of Object.entries(TEXTS)) {
    style[f] = clean(input[f]);
    if (style[f] && style[f].length > max) return { error: "too_long", field: f, style };
  }
  return { ok: true, style };
}

async function merge(pool, broker, patch, event, meta) {
  if (!isManager(broker) || !broker.agency_id) return { error: "forbidden" };
  await pool.query("UPDATE agencies SET ad_settings = COALESCE(ad_settings, '{}'::jsonb) || $2::jsonb WHERE id = $1", [broker.agency_id, JSON.stringify(patch)]);
  await UsageLog.record(pool, { agencyId: broker.agency_id, brokerId: broker.id, channel: "web", events: [{ event, ok: true, ms: null, meta }] }).catch(() => 0);
  return { ok: true };
}

const saveLogo = (pool, broker, input) => {
  const logo = readLogo(input);
  return merge(pool, broker, { logo }, "ad_settings_logo", logo);
};

async function saveStyle(pool, broker, input) {
  const r = readStyle(input);
  if (!r.ok) return r;
  const res = await merge(pool, broker, r.style, "ad_settings_style", { blocks: r.style.blocks.length, hashtags: r.style.hashtags.length });
  return res.ok ? { ok: true, style: r.style } : res;
}

module.exports = { TEXTS, FIXED_BLOCKS, get, blocksOf, readLogo, readStyle, saveLogo, saveStyle };
