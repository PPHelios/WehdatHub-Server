// tests/unit/og-card.test.js — Branded 1200×630 Open Graph preview card (photo, no-photo fallback, solo broker with no logo/agency, cache key).
"use strict";

const sharp = require("sharp");
const OgCard = require("../../lib/ogCard");

beforeEach(() => OgCard.clearOgCache());

async function solidJpeg(width = 800, height = 800, color = { r: 40, g: 120, b: 100 }) {
  return sharp({ create: { width, height, channels: 3, background: color } }).jpeg().toBuffer();
}

describe("OG preview card generator", () => {
  test("key is stable for the same unit content (shared across share links) and changes when price/photo/brand changes", () => {
    const base = { lang: "ar", title: "شقة للبيع في هايد بارك", price: "13.5 مليون ج.م", specs: "179م · 3 غرف · 3 حمامات", badge: "HP300", brandName: "Agency Alpha", logoUrl: "https://x/logo.png", imageUrl: "https://x/1.jpg" };
    expect(OgCard.ogCardKey(base)).toBe(OgCard.ogCardKey({ ...base }));
    expect(OgCard.ogCardKey(base)).not.toBe(OgCard.ogCardKey({ ...base, price: "14 مليون ج.م" }));
    expect(OgCard.ogCardKey(base)).not.toBe(OgCard.ogCardKey({ ...base, imageUrl: "https://x/2.jpg" }));
    expect(OgCard.ogCardKey(base)).not.toBe(OgCard.ogCardKey({ ...base, lang: "en" }));
    expect(OgCard.ogCardKey(base)).not.toBe(OgCard.ogCardKey({ ...base, logoUrl: "" }));
  });

  test("renders 1200×630 JPEG with photo, logo and agency name (and caches repeat calls)", async () => {
    const photoBuf = await solidJpeg(800, 1000);
    const logoBuf = await sharp({ create: { width: 200, height: 80, channels: 4, background: { r: 15, g: 63, b: 52, alpha: 1 } } }).png().toBuffer();
    const spec = { lang: "ar", title: "شقة للبيع في هايد بارك", price: "13.5 مليون ج.م", specs: "179م · 3 غرف · 3 حمامات", badge: "HP300", brandName: "Agency Alpha", photoBuf, logoBuf };

    const first = await OgCard.renderOgCard(spec);
    const second = await OgCard.renderOgCard(spec);
    expect(second).toBe(first);

    const meta = await sharp(first).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([1200, 630, "jpeg"]);
    expect(first.length).toBeGreaterThan(5_000);
  });

  test("solo broker with no logo and no agency name renders cleanly without crashing", async () => {
    const photoBuf = await solidJpeg(600, 600);
    const withBrokerName = await OgCard.renderOgCard({
      lang: "ar",
      title: "شقة للبيع في التجمع الخامس",
      price: "6.2 مليون ج.م",
      specs: "145م · 3 غرف",
      badge: "U-12",
      brandName: "أحمد محمد",
      photoBuf,
      logoBuf: null,
      noCache: true
    });
    const noBrandAtAll = await OgCard.renderOgCard({
      lang: "en",
      title: "Apartment for sale in New Cairo",
      price: "6.2M EGP",
      specs: "145 m² · 3 beds",
      badge: "",
      brandName: "",
      photoBuf: null,
      logoBuf: null,
      noCache: true
    });
    for (const buf of [withBrokerName, noBrandAtAll]) {
      const meta = await sharp(buf).metadata();
      expect([meta.width, meta.height, meta.format]).toEqual([1200, 630, "jpeg"]);
    }
  });
});
