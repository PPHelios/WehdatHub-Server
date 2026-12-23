// tests/parity/ten-tasks.test.js — The ten things people do every day, start to finish, on the website and through the app's API:
// add a unit, search, open it, share it, add a lead, log a call, book a showing, record its result, send a shortlist, record a deal.
// Each step is checked by what is saved, so a broken button in either door fails here even when both fail the same way.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const WebAuth = require("../../lib/webAuth");
const Stages = require("../../domain/leadStages");

jest.setTimeout(60000);

let h, doors;
beforeAll(async () => {
  h = await createHarness();
  const web = await signIn(h, "broker");
  const b = h.BROKERS.broker;
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const auth = { Authorization: `Bearer ${(await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token}` };
  const webPost = (path, body) => web.agent.post(`/app${path}`).set("X-CSRF-Token", web.csrf).type("form").send(body).redirects(0);
  const appPost = (path, body) => request(h.app.app).post(`/api/v1${path}`).set(auth).send(body);
  const appGet = (path) => request(h.app.app).get(`/api/v1${path}`).set(auth);
  doors = {
    website: {
      unit: (code, f) => Object.entries({ ...f, code, force: "1" }).reduce((r, [k, v]) => r.field(k, v), web.agent.post("/app/units/new").field("_csrf", web.csrf)).redirects(0),
      search: async (q) => (await web.agent.get("/app/search").query({ q })).text,
      open: async (code) => (await web.agent.get(`/app/units/${code}`)).text,
      share: (code) => webPost(`/units/${code}/share`, { lang: "ar" }),
      lead: (phone1, name) => webPost("/leads/new", { phone1, name, kind: "buyer", lawful_basis: "client_request" }),
      call: (l) => webPost(`/leads/${l.label}/contacted`, { version: l.version, outcome: "answered" }),
      book: (l, at, unit) => webPost(`/leads/${l.label}/viewing`, { at: Stages.toCairoLocal(at), unit, version: l.version }),
      result: (l) => webPost(`/leads/${l.label}/showing`, { version: l.version, came: "1" }),
      shortlist: (l, codes) => webPost("/compare", { code: codes, lead: l.label, lang: "ar" }),
      deal: (f) => webPost("/deals/new", f)
    },
    app: {
      unit: (code, f) => request(h.app.app).post("/api/v1/units").set(auth).field("fields", JSON.stringify({ ...f, code, force: "1" })),
      search: async (q) => JSON.stringify((await appGet("/search").query({ q })).body.items),
      open: async (code) => JSON.stringify((await appGet(`/units/${code}`)).body),
      share: (code) => appPost(`/units/${code}/share-link`, { lang: "ar" }),
      lead: (phone1, name) => appPost("/leads", { phone1, name, kind: "buyer", lawfulBasis: "client_request" }),
      call: (l) => appPost(`/leads/${l.label}/contacted`, { version: l.version, outcome: "answered" }),
      book: (l, at, unitCode) => appPost(`/leads/${l.label}/viewing`, { at: at.toISOString(), unitCode, version: l.version }),
      result: (l) => appPost(`/leads/${l.label}/follow-up/complete`, { version: l.version, showing: true, came: true }),
      shortlist: (l, codes) => appPost("/compare", { codes, lead: l.label, lang: "ar" }),
      deal: (f) => appPost("/deals", f)
    }
  };
});
afterAll(closeHarness);

const one = async (sql, args) => (await h.query(sql, args))[0] || null;

describe.each([["website", "TW", "0101"], ["app", "TA", "0102"]])("on the %s", (name, prefix, net) => {
  const code = `${prefix}-1`;
  const phone = `${net}2003004`;
  let door;
  const lead = async () => {
    const l = await one("SELECT * FROM leads WHERE phone_e164 LIKE '%' || $1", [phone.slice(1)]);
    return l && { ...l, label: `L-${String(l.ref).padStart(4, "0")}` };
  };
  const listing = () => one("SELECT * FROM listings WHERE code = $1", [code]);
  beforeAll(() => { door = doors[name]; });

  test("add a unit", async () => {
    await door.unit(code, { listing_type: "sale", market: "resale", property_type: "apartment", compound: "Hyde Park", price_value: "8,500,000", area_value: "150", bedrooms: "3", bathrooms: "2", owner_name: "Mr Owner", owner_phone: "01099998888" });
    const u = await listing();
    expect([Number(u?.price_value), Number(u?.area_value), u?.status]).toEqual([8500000, 150, "active"]);
  });

  test("search finds it", async () => {
    expect(await door.search("شقة 3 غرف في هايد بارك")).toContain(code);
    expect(await door.search("فيلا 6 غرف في هايد بارك")).not.toContain(code);
  });

  test("open the unit", async () => {
    expect((await door.open(code)).replace(/,/g, "")).toMatch(/8500000|8\.5/);
  });

  test("share the unit: the client's link opens", async () => {
    const r = await door.share(code);
    expect(await one("SELECT count(*)::int AS n FROM share_links WHERE listing_id = $1", [(await listing()).id])).toEqual({ n: 1 });
    const url = new URL(r.body?.url || r.text.match(/data-share-url>([^<]+)</)[1]);
    expect((await request(h.app.app).get(url.pathname + url.search)).status).toBe(200);
    expect((await request(h.app.app).get(url.pathname)).status).toBe(404); // the code alone shows nothing
  });

  test("add a lead", async () => {
    await door.lead(phone, "Mona Adel");
    expect(await lead()).toMatchObject({ name: "Mona Adel", assigned_broker_id: h.BROKERS.broker.id });
  });

  test("log a call", async () => {
    await door.call(await lead());
    expect((await lead()).last_contact_at).toBeTruthy();
    expect(await one("SELECT data->>'outcome' AS outcome FROM lead_events WHERE lead_id = $1 AND kind = 'contacted'", [(await lead()).id])).toEqual({ outcome: "answered" });
  });

  test("book a showing", async () => {
    // Each door its own hour, so the two showings of one broker do not clash.
    const at = Stages.cairoDayAt(new Date(), 2, name === "app" ? 17 : 12);
    await door.book(await lead(), at, code);
    const v = await one("SELECT * FROM viewings WHERE lead_id = $1", [(await lead()).id]);
    expect([new Date(v?.starts_at).getTime(), v?.listing_id]).toEqual([at.getTime(), (await listing()).id]);
    expect((await lead()).follow_up_kind).toBe("viewing");
  });

  test("record the showing's result once its time has passed", async () => {
    const { id } = await lead();
    await h.query("UPDATE viewings SET starts_at = now() - interval '2 hours' WHERE lead_id = $1", [id]);
    await h.query("UPDATE leads SET next_follow_up_at = (SELECT starts_at FROM viewings WHERE lead_id = $1) WHERE id = $1", [id]);
    await door.result(await lead());
    expect((await one("SELECT status FROM viewings WHERE lead_id = $1", [id])).status).toBe("attended");
    expect((await lead()).follow_up_status).not.toBe("open");
  });

  test("send a shortlist: both units and the lead are on the link", async () => {
    await h.insertListing({ code: `${prefix}-2` });
    const { id } = await lead();
    await door.shortlist(await lead(), [code, `${prefix}-2`]);
    const link = await one("SELECT listing_ids FROM compare_links WHERE lead_id = $1", [id]);
    expect(link?.listing_ids).toHaveLength(2);
    expect(link.listing_ids).toContain((await listing()).id);
  });

  test("record a deal", async () => {
    const { id, label } = await lead();
    await door.deal({ lead: label, unit: code, deal_type: "resale", price: "8400000", commission: "2.5%", status: "pending" });
    expect(await one("SELECT price::int AS price, unit_code FROM deals WHERE lead_id = $1", [id])).toEqual({ price: 8400000, unit_code: code });
  });
});
