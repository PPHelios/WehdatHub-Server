// lib/watermark.js — A unit photo shaped for a platform and, when asked, with the agency logo (Ad Studio, docs/plans/ad-studio.md §4).
// In memory only (no disk, no storage write). The logo look comes from agencies.ad_settings (corner, size, opacity); the logo
// file is fetched once per process and kept in a small cache. A photo that cannot be branded is served as it is.
"use strict";

const crypto = require("crypto");
const sharp = require("sharp");
const { openImage } = require("./images");
const { readCapped } = require("./util");
const { isLightLogo } = require("./flyerAssets");

const POSITIONS = ["tl", "tr", "bl", "br", "center"];
const SIZES = { s: 0.12, m: 0.18, l: 0.26 };
// Output frames: portrait 4:5 (Instagram), square, landscape 3:2 (portals accept 1.3–1.8); original keeps the photo's shape.
const FITS = { original: null, square: [1080, 1080], portrait: [1080, 1350], landscape: [1600, 1067] };
const MAX_SIDE = 1600;
const MAX_LOGO_BYTES = 5 * 1024 * 1024;

/** The agency's logo look with every value checked: { position, size, opacity }. */
function logoStyle(settings = {}) {
  const s = settings?.logo || {};
  const opacity = Number(s.opacity);
  return {
    position: POSITIONS.includes(s.position) ? s.position : "br",
    size: Object.hasOwn(SIZES, s.size) ? s.size : "m",
    opacity: Number.isFinite(opacity) ? Math.min(1, Math.max(0.3, opacity)) : 0.85
  };
}

/** Changes whenever the logo file, place, size or opacity does: put in photo addresses so no old copy is shown. */
function logoVersion(logoUrl, settings = {}) {
  return crypto.createHash("sha1").update(JSON.stringify([logoUrl || "", logoStyle(settings)])).digest("hex").slice(0, 10);
}

/** A mostly white logo gets a dark rounded plate (as on the flyer), so it shows on a bright photo. */
async function onPlate(logo, target) {
  const pad = Math.max(2, Math.round(target * 0.08));
  const inner = await openImage(logo).trim({ threshold: 12 }).toBuffer().catch(() => logo);
  const resized = await openImage(inner).resize(target - pad * 2, target - pad * 2, { fit: "inside" }).png().toBuffer({ resolveWithObject: true });
  const w = resized.info.width + pad * 2;
  const h = resized.info.height + pad * 2;
  const plate = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${pad * 2}" fill="#000" fill-opacity="0.55"/></svg>`);
  return sharp(plate).composite([{ input: resized.data, left: pad, top: pad }]).png().toBuffer();
}

function placeAt(position, W, H, w, h) {
  const m = Math.round(W * 0.03);
  const x = { tl: m, bl: m, tr: W - w - m, br: W - w - m, center: Math.round((W - w) / 2) }[position];
  const y = { tl: m, tr: m, bl: H - h - m, br: H - h - m, center: Math.round((H - h) / 2) }[position];
  return { left: Math.max(0, x), top: Math.max(0, y) };
}

/**
 * The photo for an ad: JPEG buffer, resized (≤ 1600 px or the platform frame) and, with `logo`, branded.
 * { buffer, branded }. Throws only on a photo sharp cannot read (the caller serves the original then).
 */
async function adPhoto(photo, { logo = null, fit = "original", settings = {} } = {}) {
  const frame = FITS[fit] || null;
  let img = openImage(photo, { failOn: "error" }).rotate();
  img = frame ? img.resize(frame[0], frame[1], { fit: "cover", position: sharp.strategy.attention }) : img.resize(MAX_SIDE, MAX_SIDE, { fit: "inside", withoutEnlargement: true });
  const base = await img.jpeg({ quality: 85 }).toBuffer({ resolveWithObject: true });
  if (!logo) return { buffer: base.data, branded: false };
  const { width: W, height: H } = base.info;
  const style = logoStyle(settings);
  let mark;
  try {
    const target = Math.max(32, Math.round(W * SIZES[style.size]));
    const source = (await isLightLogo(logo)) ? await onPlate(logo, target) : logo;
    const resized = await openImage(source).resize(target, target, { fit: "inside" }).ensureAlpha().png().toBuffer({ resolveWithObject: true });
    // Opacity: multiply the logo's alpha by a 1×1 pixel tiled over it.
    const alpha = Buffer.from([255, 255, 255, Math.round(255 * style.opacity)]);
    mark = { buffer: await sharp(resized.data).composite([{ input: alpha, raw: { width: 1, height: 1, channels: 4 }, tile: true, blend: "dest-in" }]).png().toBuffer(), w: resized.info.width, h: resized.info.height };
  } catch {
    return { buffer: base.data, branded: false }; // a broken logo never breaks the photo
  }
  const at = placeAt(style.position, W, H, mark.w, mark.h);
  const out = await sharp(base.data).composite([{ input: mark.buffer, ...at }]).jpeg({ quality: 85 }).toBuffer();
  return { buffer: out, branded: true };
}

// Logo files by URL: fetched once, at most 50 kept (a changed logo has a new URL, so no stale copy is served).
const logos = new Map();
async function logoFor(stored, { fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {}) {
  // An uploaded logo is saved as a storage key; only a full link can be fetched.
  const url = stored ? require("./supabase").photoUrl(stored) : null;
  if (!url) return null;
  if (logos.has(url)) return logos.get(url);
  let buf = null;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) buf = await readCapped(res, MAX_LOGO_BYTES);
  } catch {
    buf = null;
  }
  if (buf) {
    if (logos.size >= 50) logos.delete(logos.keys().next().value);
    logos.set(url, buf);
  }
  return buf;
}
const clearLogos = () => logos.clear();

module.exports = { POSITIONS, SIZES, FITS, logoStyle, logoVersion, adPhoto, logoFor, clearLogos };
