// tests/web/large-agency-screens.test.js — The large Aqar Prime set (300 units, 150 leads, 30 people…) opened through every plain web
// screen as the owner and as a broker: no 500, no broken text, pages of a sane size, and long lists page instead of cutting off.
"use strict";
jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const { seedLarge } = require("../../scripts/seed-aqar-prime-large");
const PARITY = require("../parity/web-app-parity.json");

jest.setTimeout(600000);
const SKIP = /(:|\*|\.xlsx|\/stream$|\/csrf$|\/login|\/pins$|\/suggest$|\/search-box$|\/check$|\/find$|\/batch$|^\/logout|\/export|\/download|\/pay\b)/;
const PATHS = Object.keys(PARITY).filter((p) => p.startsWith("/") && !SKIP.test(p));
const visible = (h) => String(h).replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();

let h, out, owner, broker;
beforeAll(async () => {
  h = await createHarness();
  await h.seedBroker("owner");
  // The harness agency's own fixtures are cleared so the numbers are the large set's alone.
  for (const t of ["deals", "leads", "listings", "viewings"]) await h.pool.query(`DELETE FROM ${t} WHERE agency_id = $1`, [h.AGENCY_A]).catch(() => {});
  out = await seedLarge(h.pool, h.AGENCY_A, { now: new Date() });
  owner = await signIn(h, "owner");
  const b = (await h.query("SELECT b.* FROM brokers b JOIN leads l ON l.assigned_broker_id = b.id WHERE b.agency_id = $1 AND b.role = 'broker' GROUP BY b.id ORDER BY count(*) DESC LIMIT 1", [h.AGENCY_A]))[0];
  broker = await signIn(h, b);
});
afterAll(() => closeHarness());

for (const who of ["owner", "broker"]) {
  test(`every screen loads with the large set as the ${who}: no 500, no broken text, a sane page size`, async () => {
    const s = who === "owner" ? owner : broker;
    const bad = [];
    for (const p of PATHS) {
      const r = await s.agent.get(`/app${p}`).redirects(0);
      const text = visible(r.text || "");
      const size = Buffer.byteLength(r.text || "");
      if (r.status >= 500 || /\bundefined\b|\bNaN\b|\[object Object\]/.test(text) || size > 1500000) bad.push({ p, status: r.status, size, broken: /\bundefined\b|\bNaN\b|\[object Object\]/.exec(text)?.[0] });
    }
    expect(bad).toEqual([]);
  });
}

test("long lists page: 300 units and 150 leads are not all dumped into one page, and a next-page control is there", async () => {
  for (const [path, re] of [["/units", /href="\/app\/units\/[^"]+"/g], ["/leads", /href="\/app\/leads\/[^"]+"/g], ["/deals", /href="\/app\/deals\/[^"]+"/g], ["/owners", /href="\/app\/owners\/[^"]+"/g]]) {
    const r = await owner.agent.get(`/app${path}`);
    const items = (r.text.match(re) || []).length;
    expect([path, items < 120]).toEqual([path, true]); // one page, not the whole list
    expect([path, /data-pager|rel="next"|page=\d|offset=\d|load-more|data-more/.test(r.text)]).toEqual([path, true]);
    expect(Buffer.byteLength(r.text)).toBeLessThan(400000);
  }
});
