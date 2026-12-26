// tests/web/payment.test.js — The website's payment pages: the calculator and its live result, a payment offer from make to
// the client's page and showing request, the search by budget, and who is kept out.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Catalogue = require("../../services/catalogue");

jest.setTimeout(90000);

const PHONE_UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/125.0 Mobile Safari/537.36";

let h;
let project;
beforeEach(async () => {
  h = await createHarness();
  await h.approvePlaces([["badya", "Badya", null]]);
  const admin = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.admin.id]))[0];
  project = (await Catalogue.saveProject(h.pool, admin, { name: "Badya", delivery_year: "2029" })).project;
  await h.insertListing({ code: "PAY-1", price_value: 10000000, project_id: project.id, compound: "Badya", inventory_type: "primary_unit", payment_terms: { plans_own: true, plans: [{ name: "Plan 8", down_payment_pct: 10, years: 8, frequency: "quarterly", maintenance_pct: 8 }] } });
});
afterAll(closeHarness);

const bytes = (req) => req.buffer(true).parse((res, cb) => {
  const chunks = [];
  res.on("data", (c) => chunks.push(c));
  res.on("end", () => cb(null, Buffer.concat(chunks)));
});
const stateOf = (text) => text.match(/name="state" value="([^"]*)"/)[1].replace(/&amp;/g, "&");

describe("calculator", () => {
  test("shows the unit's plan; the live result part follows the price and warns outside the limits", async () => {
    const { agent } = await signIn(h, "broker");
    const page = await agent.get("/app/payment?unit=PAY-1");
    expect(page.status).toBe(200);
    expect(page.text).toContain("Plan 8");
    expect(page.text).toContain("data-disclaimer");
    expect(page.text).toMatch(/calculator\.js\?v=/);
    const state = new URLSearchParams(stateOf(page.text));
    const same = await agent.get(`/app/payment/quote?${state}`);
    expect(same.text).toContain("1,000,000");
    expect(same.text).not.toContain("data-pay-outside");
    expect(same.text).toContain("data-excel-link");
    state.set("price", "9000000");
    const cheaper = await agent.get(`/app/payment/quote?${state}`);
    expect(cheaper.text).toContain("900,000");
    expect(cheaper.text).toContain('data-pay-outside="price"');
    state.set("price", "");
    expect((await agent.get(`/app/payment/quote?${state}`)).text).toContain('data-ready="1"');
    state.set("dp0", "100");
    state.set("dl0", "50");
    expect((await agent.get(`/app/payment/quote?${state}`)).text).toContain("data-pay-error");
  });

  test("the Excel file carries the maintenance, the total and the disclaimer; an unknown unit shows no other unit", async () => {
    const { agent } = await signIn(h, "broker");
    const file = await bytes(agent.get("/app/payment/schedule.xlsx?unit=PAY-1"));
    expect(file.status).toBe(200);
    const wb = new (require("exceljs").Workbook)();
    await wb.xlsx.load(file.body);
    const cells = [];
    wb.worksheets[0].eachRow((r) => cells.push(r.values.slice(1)));
    expect(cells.some((c) => c[0] === "السعر (ج.م)" && c[1] === 10000000)).toBe(true);
    expect(cells.some((c) => c[1] === "الصيانة" && c[2] === 800000)).toBe(true);
    expect(cells.some((c) => c[0] === "الإجمالي" && c[2] === 10800000)).toBe(true);
    expect(String(cells.at(-1)[0])).toContain("استرشادي");
    expect((await agent.get("/app/payment?unit=NOPE-9")).status).toBe(404);
  });
});

describe("payment offer", () => {
  test("made, sent, opened by the client with a showing request; a withdrawn link says so", async () => {
    const { agent, csrf } = await signIn(h, "broker");
    const state = stateOf((await agent.get("/app/payment?unit=PAY-1")).text);
    const made = await agent.post("/app/payment/offers").type("form").send({ _csrf: csrf, state, client_name: "منى", to: "01012345678", lang: "ar" });
    expect(made.status).toBe(303);
    const at = made.headers.location.split("?")[0];
    const offer = await agent.get(at);
    expect(offer.text).toContain('data-status="ready"');
    const sent = await agent.post(`${at}/send`).type("form").send({ _csrf: csrf });
    const link = sent.text.match(/data-share-url dir="ltr">([^<]+)</)[1];
    const path = new URL(link).pathname;
    const bad = await agent.post(`${at}/send`).type("form").send({ _csrf: csrf, commission: "2" });
    expect(bad.status).toBe(422);
    const withFee = await agent.post(`${at}/send`).type("form").send({ _csrf: csrf, commission: "2%" });
    expect(withFee.text).toContain("العمولة: 2%");
    const usd = await agent.post(`${at}/send`).type("form").send({ _csrf: csrf, commission: "2000", commission_currency: "USD" });
    expect(usd.text).toContain("العمولة: 2,000 USD");
    expect((await request(h.app.app).get(path)).text).toContain("2,000 USD");

    await h.query("UPDATE payment_offers SET sent_at = now() - interval '1 minute', created_at = now() - interval '1 minute'");
    const client = request(h.app.app);
    const seen = await client.get(path).set("User-Agent", PHONE_UA);
    expect(seen.status).toBe(200);
    expect(seen.headers["x-robots-tag"]).toContain("noindex");
    expect(seen.text).toContain("10,000,000");
    expect(seen.text).toContain("data-disclaimer");
    expect(seen.text).toContain("السعر بتاريخ");
    expect(seen.text).not.toMatch(/ساري|مدة العرض/);
    expect(seen.text).toContain('id="interest"');
    expect(seen.text).not.toContain(project.id);
    const team = await agent.get(path).set("User-Agent", PHONE_UA);
    expect(team.text).toContain("data-team-view");
    expect(team.text).not.toContain('id="interest"');
    expect((await h.query("SELECT open_count FROM payment_offers"))[0].open_count).toBe(1);

    const pdf = await bytes(client.get(`${path}/schedule.pdf`).set("User-Agent", PHONE_UA));
    expect(pdf.body.subarray(0, 4).toString()).toBe("%PDF");
    const asked = await client.post(path).set("User-Agent", PHONE_UA).type("form").send({ name: "منى", phone: "01012345678" });
    expect(asked.status).toBe(303);
    expect((await h.query("SELECT showing_count, pdf_count FROM payment_offers"))[0]).toEqual({ showing_count: 1, pdf_count: 1 });
    expect((await h.query("SELECT name FROM leads")).map((r) => r.name)).toContain("منى");

    await agent.post(`${at}/revoke`).type("form").send({ _csrf: csrf });
    const gone = await client.get(path);
    expect(gone.status).toBe(410);
    expect(gone.text).toContain('data-public-offer="revoked"');
    expect(gone.text).not.toContain("10,000,000");
  });

  test("an offer for a unit that became private hides price, specs and photos, returns 404 on PDF, and refuses POST", async () => {
    const { agent, csrf } = await signIn(h, "broker");
    await h.query("INSERT INTO listing_images (agency_id, listing_id, url, position) VALUES ($1, (SELECT id FROM listings WHERE code = 'PAY-1'), 'units/pay-1.jpg', 0)", [h.AGENCY_A]);
    const state = stateOf((await agent.get("/app/payment?unit=PAY-1")).text);
    const made = await agent.post("/app/payment/offers").type("form").send({ _csrf: csrf, state, client_name: "منى", lang: "ar" });
    const at = made.headers.location.split("?")[0];
    const sent = await agent.post(`${at}/send`).type("form").send({ _csrf: csrf });
    const path = new URL(sent.text.match(/data-share-url dir="ltr">([^<]+)</)[1]).pathname;
    const client = request(h.app.app);
    await h.query("UPDATE listings SET is_private = true WHERE code = 'PAY-1'");

    const page = await client.get(path).set("User-Agent", PHONE_UA);
    expect(page.status).toBe(410);
    expect(page.text).toContain('data-offer-unavailable="true"');
    expect(page.text).not.toContain("10,000,000");
    expect(page.text).not.toContain("PAY-1");
    expect(page.text).not.toContain("pay-1.jpg");
    expect(page.text).not.toContain("carousel.js");
    expect(page.text).not.toContain('id="interest"');
    expect((await client.get(`${path}/schedule.pdf`).set("User-Agent", PHONE_UA)).status).toBe(404);
    expect((await client.post(path).set("User-Agent", PHONE_UA).type("form").send({ name: "منى", phone: "01012345678" })).status).toBe(410);
    expect(await h.query("SELECT id FROM leads")).toHaveLength(0);
  });

  test("send refuses an offer whose unit moved to compound_state needs_fix after creation", async () => {
    const { agent, csrf } = await signIn(h, "admin");
    await h.query("UPDATE listings SET broker_id = $1 WHERE code = 'PAY-1'", [h.BROKERS.admin.id]);
    const state = stateOf((await agent.get("/app/payment?unit=PAY-1")).text);
    const made = await agent.post("/app/payment/offers").type("form").send({ _csrf: csrf, state, client_name: "منى", lang: "ar" });
    const at = made.headers.location.split("?")[0];
    const offerId = at.split("/").pop();
    await h.query("UPDATE listings SET compound_state = 'needs_fix' WHERE code = 'PAY-1'");

    const Offers = require("../../services/paymentOffers");
    const Vis = require("../../lib/visibility");
    const admin = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.admin.id]))[0];
    expect(await Vis.run(admin, () => Offers.send(h.pool, admin, offerId))).toEqual({ error: "held_back" });

    const res = await agent.post(`${at}/send`).type("form").send({ _csrf: csrf });
    expect(res.status).toBe(422);
    expect(res.text).not.toContain("data-share-url");
  });

  test("returns 503 Retry-After: 5 when the PDF queue is full", async () => {
    const { agent, csrf } = await signIn(h, "broker");
    const state = stateOf((await agent.get("/app/payment?unit=PAY-1")).text);
    const made = await agent.post("/app/payment/offers").type("form").send({ _csrf: csrf, state, client_name: "منى", lang: "ar" });
    const at = made.headers.location.split("?")[0];
    const sent = await agent.post(`${at}/send`).type("form").send({ _csrf: csrf });
    const path = new URL(sent.text.match(/data-share-url dir="ltr">([^<]+)</)[1]).pathname;
    const Offers = require("../../services/paymentOffers");
    const spy = jest.spyOn(Offers, "renderPdf").mockRejectedValueOnce(Object.assign(new Error("QUEUE_FULL"), { code: "QUEUE_FULL" }));
    try {
      const res = await request(h.app.app).get(`${path}/schedule.pdf`).set("User-Agent", PHONE_UA);
      expect(res.status).toBe(503);
      expect(res.headers["retry-after"]).toBe("5");
    } finally {
      spy.mockRestore();
    }
  });

  test("outside the limits waits for a manager, who sees it and approves", async () => {
    const { agent, csrf } = await signIn(h, "broker");
    const state = new URLSearchParams(stateOf((await agent.get("/app/payment?unit=PAY-1")).text));
    state.set("price", "9000000");
    const made = await agent.post("/app/payment/offers").type("form").send({ _csrf: csrf, state: String(state) });
    const at = made.headers.location.split("?")[0];
    expect((await agent.get(at)).text).not.toContain(`${at}/send`);
    const manager = await signIn(h, "admin");
    expect((await manager.agent.get("/app/payment/offers?status=needs_approval")).text).toContain("data-offer=");
    expect((await manager.agent.get("/app/access-requests")).text).toContain('data-offers-waiting="1"');
    expect((await manager.agent.post(`${at}/approve`).type("form").send({ _csrf: manager.csrf })).status).toBe(303);
    expect((await agent.get(at)).text).toContain(`${at}/send`);
  });

  test("without a CSRF token nothing is made", async () => {
    const { agent } = await signIn(h, "broker");
    expect((await agent.post("/app/payment/offers").type("form").send({ state: "unit=PAY-1" })).status).toBe(403);
    expect((await h.query("SELECT count(*)::int AS n FROM payment_offers"))[0].n).toBe(0);
  });
});

describe("budget, links into the pages and roles", () => {
  test("units within the budget are listed with a way into the calculator and the comparison", async () => {
    const { agent } = await signIn(h, "broker");
    const fit = await agent.get("/app/payment/fit?down=1500000&installment=300000&frequency=quarterly");
    expect(fit.text).toContain('data-fit="PAY-1"');
    expect(fit.text).toContain("/app/payment?unit=PAY-1");
    expect(fit.text).toContain('action="/app/compare"');
    expect((await agent.get("/app/units/PAY-1")).text).toContain("/app/payment?unit=PAY-1");
    const present = await agent.get(`/app/catalogue/projects/${project.id}/present`);
    expect(present.text).toContain(`/app/payment?project=${project.id}#pay-send`);
    const old = await agent.get(`/app/catalogue/projects/${project.id}/calculator?unit=PAY-1`);
    expect(old.headers.location).toBe("/app/payment?unit=PAY-1");
  });

  test("data entry has no payment pages", async () => {
    await h.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [h.BROKERS.colleague.id]);
    const { agent } = await signIn(h, "colleague");
    for (const url of ["/app/payment?unit=PAY-1", "/app/payment/offers", "/app/payment/fit"]) {
      const res = await agent.get(url);
      expect([res.status, res.headers.location]).toEqual([303, "/app/units"]);
    }
  });
});

test("a resale unit shows its fixed plan, and numbers in its description are saved in one tap", async () => {
  await h.insertListing({ code: "RES-1", price_value: 6000000, down_payment_value: 1500000, remaining_amount: 3500000, installment_value: 250000, market: "resale", inventory_type: "resale_unit" });
  await h.insertListing({ code: "RES-2", price_value: 6000000, market: "resale", inventory_type: "resale_unit" });
  await h.query("UPDATE listings SET raw_text = $1 WHERE code = 'RES-2'", ["المدفوع 2 مليون\nالمتبقي 3 مليون\nالقسط ربع سنوي 150 ألف"]);
  const { agent } = await signIn(h, "admin");
  const page = await agent.get("/app/payment?unit=RES-1");
  expect(page.text).toContain("data-current-plan");
  expect(page.text).not.toContain('name="dp0"');
  const old = await agent.get("/app/payment?unit=RES-2");
  expect(old.text).toContain("data-found");
  // Its text states installments that are not saved: the full price in cash must not go to a client.
  expect(old.text).toContain('data-pay-error="to_owner"');
  const csrf = old.text.match(/name="_csrf" value="([^"]+)"/)[1];
  expect((await agent.post("/app/payment/resale-fill").type("form").send({ _csrf: csrf, unit: "RES-2" })).status).toBe(303);
  const [row] = await h.query("SELECT down_payment_value, remaining_amount, installment_value FROM listings WHERE code = 'RES-2'");
  expect([Number(row.down_payment_value), Number(row.remaining_amount), Number(row.installment_value)]).toEqual([2000000, 3000000, 150000]);
});
