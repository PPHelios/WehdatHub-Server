// lib/ogCard.js — Branded 1200×630 Open Graph preview card for shared client links (units, payment offers, comparisons).
// Deterministic and zero-AI: draws with Satori + Cairo fonts (reusing lib/schedulePdf.js RTL text helpers) and sharp.
// In-memory LRU cache keyed by content hash so all share links for the same unit share one cached JPEG (no disk writes).
"use strict";

const crypto = require("crypto");
const satori = require("satori").default || require("satori");
const { openImage } = require("./images");
const { fetchBuf, prepareLogo, fitInto } = require("./flyerAssets");
const { fonts, el, text, clip } = require("./schedulePdf");
const U = require("./util");
const Tokens = require("../domain/designTokens");

const WIDTH = 1200;
const HEIGHT = 630;
const PAD = 56;
const MAX_CACHE_ENTRIES = 100;
// shortcut: renders on the main thread behind a small limiter; move to a worker thread if uncached preview traffic spikes.
const renderLimiter = U.createLimiter(2, { maxQueue: 8 });

const C = Tokens.COLORS.light;
const P = Tokens.PALETTE.light;
const GOLD = P["logo-gold-1"];
const BRAND_BG = `linear-gradient(135deg, ${C["brand-hi"]} 0%, ${C.brand} 55%, ${C["brand-strong"]} 100%)`;
const SCRIM = "linear-gradient(180deg, rgba(8, 25, 21, 0.36) 0%, rgba(8, 25, 21, 0.14) 36%, rgba(8, 25, 21, 0.72) 68%, rgba(8, 25, 21, 0.94) 100%)";

const cache = new Map();

function cacheGet(key) {
  if (!cache.has(key)) return null;
  const val = cache.get(key);
  // Refresh insertion order for simple LRU eviction.
  cache.delete(key);
  cache.set(key, val);
  return val;
}

function cacheSet(key, buf) {
  if (cache.has(key)) cache.delete(key);
  else if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
  cache.set(key, buf);
}

/** Deterministic 12-char cache key from the card's visible fields (shared across all links for the same unit). */
function ogCardKey({ lang = "ar", title = "", price = "", specs = "", badge = "", brandName = "", logoUrl = "", imageUrl = "" } = {}) {
  const payload = JSON.stringify({ lang: lang === "en" ? "en" : "ar", title, price, specs, badge, brandName, logoUrl, imageUrl });
  return crypto.createHash("sha256").update(payload).digest("base64url").slice(0, 12);
}

/** Crops a raw photo buffer into a 1200×630 JPEG data URI, or null if unusable. */
async function coverPhotoDataUri(rawBuf) {
  if (!rawBuf) return null;
  try {
    const buf = await openImage(rawBuf)
      .rotate()
      .resize(WIDTH, HEIGHT, { fit: "cover", position: "attention" })
      .jpeg({ quality: 82 })
      .toBuffer();
    return `data:image/jpeg;base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

/** Prepares an agency logo for the top pill (aspect-preserved inside 150×44). */
async function logoForPill(rawBuf) {
  if (!rawBuf) return null;
  try {
    const logo = await prepareLogo(rawBuf);
    if (!logo?.src) return null;
    const fit = fitInto(logo.w, logo.h, 150, 44);
    return { src: logo.src, w: Math.max(1, Math.round(fit.w)), h: Math.max(1, Math.round(fit.h)) };
  } catch {
    return null;
  }
}

/** Builds the Satori element tree for a 1200×630 preview card (solo-safe: logo and agency name are both optional). */
function buildOgTree({ lang = "ar", title = "", price = "", specs = "", badge = "", brandName = "", photoUri = null, logo = null }) {
  const rtl = lang !== "en";
  const safeBrand = clip(String(brandName || "").trim(), 42);
  const safeTitle = clip(String(title || "").trim(), 72);
  const safePrice = clip(String(price || "").trim(), 34);
  const safeSpecs = clip(String(specs || "").trim(), 96);
  const safeBadge = clip(String(badge || "").trim(), 24);

  // Top brand pill: logo + name, logo only, name only (agency or solo broker), or omitted cleanly.
  const brandPill = logo || safeBrand
    ? el(
        "div",
        {
          flexDirection: rtl ? "row-reverse" : "row",
          alignItems: "center",
          columnGap: 14,
          padding: logo ? "10px 20px" : "12px 24px",
          borderRadius: 999,
          backgroundColor: logo ? "rgba(255, 255, 255, 0.96)" : "rgba(8, 41, 33, 0.82)",
          border: logo ? "1px solid rgba(255, 255, 255, 0.9)" : "1px solid rgba(255, 255, 255, 0.24)"
        },
        [
          logo ? { type: "img", props: { src: logo.src, width: logo.w, height: logo.h, style: { width: logo.w, height: logo.h, objectFit: "contain" } } } : null,
          safeBrand
            ? el("div", { maxWidth: 420 }, [
                text(safeBrand, {
                  size: 24,
                  weight: 700,
                  color: logo ? C["brand-strong"] : P.white,
                  rtl,
                  style: { width: "auto" }
                })
              ])
            : null
        ].filter(Boolean)
      )
    : null;

  const badgePill = safeBadge
    ? el(
        "div",
        {
          padding: "10px 22px",
          borderRadius: 999,
          backgroundColor: "rgba(8, 41, 33, 0.84)",
          border: `1.5px solid ${GOLD}`
        },
        [text(safeBadge, { size: 22, weight: 700, color: GOLD, rtl: false, style: { width: "auto" } })]
      )
    : null;

  const topBar = el(
    "div",
    {
      width: "100%",
      flexDirection: rtl ? "row-reverse" : "row",
      justifyContent: "space-between",
      alignItems: "center"
    },
    [brandPill || el("div", {}, ""), badgePill || el("div", {}, "")]
  );

  // Bottom text block: bold price, crisp headline, single-line clean specs.
  const bottomBlock = el(
    "div",
    {
      width: "100%",
      flexDirection: "column",
      alignItems: rtl ? "flex-end" : "flex-start",
      rowGap: 10
    },
    [
      // Accent rule
      el("div", { width: 72, height: 6, borderRadius: 999, backgroundColor: GOLD, marginBottom: 4 }, ""),
      safePrice
        ? text(safePrice, {
            size: photoUri ? 56 : 64,
            weight: 700,
            color: P.white,
            rtl,
            style: { lineHeight: 1.15 }
          })
        : null,
      safeTitle
        ? text(safeTitle, {
            size: safePrice ? 36 : 46,
            weight: 700,
            color: safePrice ? "rgba(248, 250, 252, 0.96)" : P.white,
            rtl,
            style: { lineHeight: 1.25 }
          })
        : null,
      safeSpecs
        ? text(safeSpecs, {
            size: 25,
            weight: 400,
            color: "rgba(226, 238, 234, 0.92)",
            rtl,
            style: { lineHeight: 1.3 }
          })
        : null
    ].filter(Boolean)
  );

  return el(
    "div",
    {
      width: WIDTH,
      height: HEIGHT,
      position: "relative",
      background: BRAND_BG,
      fontFamily: "Cairo",
      overflow: "hidden"
    },
    [
      // Background photo when available
      photoUri
        ? {
            type: "img",
            props: {
              src: photoUri,
              width: WIDTH,
              height: HEIGHT,
              style: { position: "absolute", top: 0, left: 0, width: WIDTH, height: HEIGHT, objectFit: "cover" }
            }
          }
        : // Subtle decorative shape for no-photo fallback cards
          el("div", {
            position: "absolute",
            top: -120,
            [rtl ? "left" : "right"]: -120,
            width: 520,
            height: 520,
            borderRadius: 999,
            backgroundColor: "rgba(226, 193, 106, 0.09)",
            border: "2px solid rgba(226, 193, 106, 0.16)"
          }, ""),
      // Gradient scrim for guaranteed text contrast on any photo
      photoUri ? el("div", { position: "absolute", top: 0, left: 0, width: WIDTH, height: HEIGHT, background: SCRIM }, "") : null,
      // Foreground content
      el(
        "div",
        {
          position: "relative",
          width: "100%",
          height: "100%",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: `${PAD}px`
        },
        [topBar, bottomBlock]
      )
    ].filter(Boolean)
  );
}

/**
 * Renders a 1200×630 JPEG Buffer for Open Graph previews, cached in memory by content hash.
 * Accepts optional pre-fetched `photoBuf` / `logoBuf` (handy for tests); otherwise fetches safely via `fetchBuf`.
 */
async function renderOgCard(spec = {}) {
  const key = spec.cacheKey || ogCardKey(spec);
  if (!spec.noCache) {
    const hit = cacheGet(key);
    if (hit) return hit;
  }

  return renderLimiter(async () => {
    if (!spec.noCache) {
      const hit = cacheGet(key);
      if (hit) return hit;
    }
    const [fontList, rawPhoto, rawLogo] = await Promise.all([
      fonts(),
      spec.photoBuf !== undefined ? spec.photoBuf : spec.imageUrl ? fetchBuf(spec.imageUrl) : null,
      spec.logoBuf !== undefined ? spec.logoBuf : spec.logoUrl ? fetchBuf(spec.logoUrl) : null
    ]);
    const [photoUri, logo] = await Promise.all([coverPhotoDataUri(rawPhoto), logoForPill(rawLogo)]);
    const tree = buildOgTree({ ...spec, photoUri, logo });
    const svg = await satori(tree, { width: WIDTH, height: HEIGHT, fonts: fontList });
    const buf = await openImage(Buffer.from(svg))
      .flatten({ background: C["brand-strong"] })
      .jpeg({ quality: 84, mozjpeg: true })
      .toBuffer();

    if (!spec.noCache) cacheSet(key, buf);
    return buf;
  });
}

/** Clears the in-memory OG card cache (for tests). */
function clearOgCache() {
  cache.clear();
}

module.exports = { WIDTH, HEIGHT, ogCardKey, buildOgTree, renderOgCard, clearOgCache };
