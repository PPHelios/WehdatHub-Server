"use strict";

const Qr = require("../../lib/qr");

test("same input gives the same SVG; no inline style; label is escaped", () => {
  const url = "https://play.google.com/store/apps/details?id=com.wehdathub";
  const svg = Qr.toSvg(url, 'A"<b>');
  expect(Qr.toSvg(url, 'A"<b>')).toBe(svg);
  expect(svg).toMatch(/^<svg viewBox="0 0 (\d+) \1" role="img"/);
  expect(svg).not.toMatch(/style=/);
  expect(svg).not.toContain("<b>");
  expect(Qr.toSvg(`${url}x`)).not.toBe(svg);
});
