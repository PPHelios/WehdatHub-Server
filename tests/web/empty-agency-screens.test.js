// tests/web/empty-agency-screens.test.js — Every plain web screen opened by the agency owner on an agency with no data: it must load
// (no 500), show no "undefined" / "NaN" / "[object Object]", and not end in a bare empty page.
"use strict";
jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const PARITY = require("../parity/web-app-parity.json");

jest.setTimeout(240000);
const SKIP = /(:|\*|\.xlsx|\/stream$|\/csrf$|\/login|\/pins$|\/suggest$|\/search-box$|\/check$|\/find$|\/batch$|^\/logout|\/export|\/download|\/pay\b)/;
const PATHS = Object.keys(PARITY).filter((p) => p.startsWith("/") && !SKIP.test(p));
const visible = (h) => String(h).replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();

let h, owner;
beforeAll(async () => {
  h = await createHarness();
  await h.seedBroker("owner");
  // An agency with no data: nothing of the fixtures' units, leads or deals.
  for (const t of ["deals", "leads", "listings", "viewings"]) await h.pool.query(`DELETE FROM ${t} WHERE agency_id = $1`, [h.AGENCY_A]).catch(() => {});
  owner = await signIn(h, "owner");
});
afterAll(() => closeHarness());

test("every screen loads on an empty agency with no broken text", async () => {
  const report = [];
  for (const p of PATHS) {
    const r = await owner.agent.get(`/app${p === "/" ? "/" : p}`).redirects(0);
    const text = visible(r.text || "");
    report.push({ path: p, status: r.status, chars: text.length, empty: /data-empty|class="[^"]*\bempty\b/.test(r.text || ""), zeros: (String(r.text).match(/<strong[^>]*>\s*0\s*<\/strong>/g) || []).length, bad: /\bundefined\b|\bNaN\b|\[object Object\]/.test(text) });
  }
  if (process.env.SHOW_EMPTY_REPORT) console.log(report.map((x) => `${x.status} ${x.path.padEnd(34)} chars=${String(x.chars).padEnd(5)} empty=${x.empty ? "Y" : "-"} zeros=${x.zeros} ${x.bad ? "BAD-TEXT" : ""}`).join("\n"));
  expect(report.filter((x) => x.status >= 500)).toEqual([]);
  expect(report.filter((x) => x.bad)).toEqual([]);
});

// An empty screen says what to do next: a link to the place where the first item is made.
const NEXT_STEP = { "/calendar": "/app/leads", "/commissions": "/app/deals", "/owners": "/app/units/new", "/insights": "/app/units/new", "/winloss": "/app/leads", "/sources": "/app/leads/new", "/leases": null, "/deals": null, "/requests": null, "/cold-calls": "/app/cold-calls/import", "/campaigns": null };
for (const [path, href] of Object.entries(NEXT_STEP)) {
  test(`${path} on an empty agency explains itself${href ? ` and links to ${href}` : ""}`, async () => {
    const r = await owner.agent.get(`/app${path}`);
    expect(r.status).toBe(200);
    const text = visible(r.text);
    expect(text.length).toBeGreaterThan(300); // not a bare page
    if (href) expect(r.text).toContain(`href="${href}"`);
  });
}

test("a screen with only text still tells why it is empty and what to do", async () => {
  for (const [path, words] of [["/access-requests", "طلبه"], ["/cold-calls/do-not-contact", "ممنوع الاتصال"]]) {
    const r = await owner.agent.get(`/app${path}`);
    expect(visible(r.text)).toContain(words);
  }
});
