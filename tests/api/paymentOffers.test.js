// Payment offers over the API and the service: checked numbers, approval, sending, agency and lead isolation, the
// client link's counting, and "by client's budget".
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const Offers = require("../../services/paymentOffers");
const Compare = require("../../lib/compareLinks");
const Share = require("../../lib/shareLinks");
const Leads = require("../../services/leads");
const Privacy = require("../../services/privacy");
const Catalogue = require("../../services/catalogue");

jest.setTimeout(120000);

let h;
beforeAll(async () => {
  h = await createHarness();
  await h.seedBroker("manager");
  await h.insertListing({ code: "A-1", price_value: 6000000, inventory_type: "primary_unit", payment_terms: { plans: [{ name: "10/8", down_payment_pct: 10, years: 8, maintenance_pct: 8, notes: "SENTINEL_PLAN", plan_id: "project:secret" }] }, details: { notes: "SENTINEL_NOTE", owner_phone: "01099998888" } });
  await h.insertListing({ code: "USD-1", price_value: 250000, inventory_type: "primary_unit", details: { currency: "USD" }, payment_terms: { plans: [{ down_payment_pct: 20, years: 4 }] } });
  await h.insertListing({ code: "RS-1", price_value: 5000000, down_payment_value: 1500000, remaining_amount: 3500000, installment_value: 250000, payment_frequency: "quarterly", details: { transfer_fee: 100000 } });
  await h.insertListing({ code: "B-1", price_value: 4000000, agency_id: h.AGENCY_B, broker_id: h.BROKERS.rival.id });
});
afterAll(() => closeHarness());

const api = () => request(h.app.app);
const auth = {};
async function login(who) {
  if (!auth[who]) {
    const b = h.BROKERS[who];
    const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
    const res = await api().post("/api/v1/auth/code/verify").send({ phone: b.phone, code });
    auth[who] = { Authorization: `Bearer ${res.body.token}` };
  }
  return auth[who];
}
const post = async (who, path, body = {}) => api().post(`/api/v1${path}`).set(await login(who)).send(body);
const read = async (who, path) => api().get(`/api/v1${path}`).set(await login(who));
const actor = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const plan = (extra = {}) => ({ down_payment_pct: 10, years: 8, frequency: "quarterly", maintenance_pct: 8, ...extra });

test("source gives a unit's plans with no internal data; another agency's unit and a rival are refused", async () => {
  const res = await read("broker", "/payment/source?unit=A-1");
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ kind: "unit", unit: { code: "A-1", price: 6000000, currency: "EGP", resale: null }, can_approve: false });
  expect(res.body.plans).toHaveLength(1);
  expect(JSON.stringify(res.body)).not.toMatch(/SENTINEL|01099998888|project:secret/);
  expect((await read("broker", "/payment/source?unit=B-1")).status).toBe(404);
  expect((await read("rival", "/payment/source?unit=A-1")).status).toBe(404);
});

test("a dollar unit keeps its currency, and a resale unit its own numbers", async () => {
  expect((await read("broker", "/payment/source?unit=USD-1")).body.unit).toMatchObject({ currency: "USD", price: 250000 });
  const rs = (await read("broker", "/payment/source?unit=RS-1")).body.unit.resale;
  expect(rs).toMatchObject({ to_owner: 1500000, transfer_fee: 100000, remaining: 3500000, installment: 250000, frequency: "quarterly" });
  const q = await post("broker", "/payment/quote", { unit: "RS-1", options: [{ resale: rs }] });
  expect(q.body.results[0]).toMatchObject({ ok: true, installments: 14, grand_total: 5100000 });
  // A resale's plan is fixed: numbers sent from outside change nothing.
  const changed = await post("broker", "/payment/quote", { unit: "RS-1", price: 1, options: [{ resale: { ...rs, to_owner: 1, remaining: 0 } }] });
  expect(changed.body.results[0]).toMatchObject({ grand_total: 5100000, current: { remaining: 3500000 } });
});

test("a resale linked to a developer project keeps its own plan; installments with no balance cannot be sent", async () => {
  await h.insertListing({ code: "RS-2", price_value: 5000000, inventory_type: "resale_unit", down_payment_value: 1500000, remaining_amount: 3500000, payment_terms: { plans: [{ name: "10/8", down_payment_pct: 10, years: 8, source: "project" }] } });
  const linked = (await read("broker", "/payment/source?unit=RS-2")).body;
  expect(linked).toMatchObject({ plans: [], unit: { resale: { to_owner: 1500000, remaining: 3500000 } } });
  await h.insertListing({ code: "RS-3", price_value: 5000000, inventory_type: "resale_unit", down_payment_value: 1500000, installment_value: 250000 });
  const quote = await post("broker", "/payment/quote", { unit: "RS-3", options: [{}] });
  expect(quote.body).toMatchObject({ field: "to_owner" });
  expect((await post("broker", "/payment/offers", { unit: "RS-3", options: [{}], client_name: "Mona Adel", lang: "ar" })).status).toBe(422);
});

test("quote works the numbers itself, names what steps outside, and refuses bad or tampered input", async () => {
  const ok = await post("broker", "/payment/quote", { unit: "A-1", options: [{ plan: plan() }] });
  expect(ok.body.results[0]).toMatchObject({ down: 600000, installments: 32, installment: 168750, maintenance: 480000 });
  expect(ok.body.exceptions).toEqual([[]]);
  const low = await post("broker", "/payment/quote", { unit: "A-1", price: 5500000, options: [{ plan: plan() }] });
  expect(low.body.exceptions).toEqual([["price"]]);
  for (const [bad, field] of [[{ price: -5 }, "price"], [{ options: [{ plan: plan({ down_payment_pct: 150 }) }] }, "down_payment_pct"], [{ options: [{ plan: plan({ years: 99 }) }] }, "years"], [{ options: [{ plan: plan(), fees: ["made-up"] }] }, "fees"], [{ options: [{ resale: { to_owner: 1, remaining: 0 } }] }, "resale"], [{ options: [] }, "options"]]) {
    const res = await post("broker", "/payment/quote", { unit: "A-1", options: [{ plan: plan() }], ...bad });
    expect([res.status, res.body.field]).toEqual([422, field]);
  }
});

test("an offer inside the plans is ready; its numbers come from the server, never the client's", async () => {
  const res = await post("broker", "/payment/offers", { unit: "A-1", lang: "en", options: [{ plan: plan(), result: { down: 1 } }], to: "01012345678" });
  expect(res.status).toBe(201);
  expect(res.body.offer).toMatchObject({ status: "ready", price: 6000000, mine: true, can_send: true, can_decide: false });
  expect(res.body.offer.options[0].result.down).toBe(600000);
  expect(JSON.stringify(res.body)).not.toMatch(/SENTINEL|01099998888|project:secret|photo_keys|token/);

  const sent = await post("broker", `/payment/offers/${res.body.offer.id}/send`);
  expect(sent.status).toBe(200);
  expect(sent.body.url).toMatch(/\/agency-alpha\/offer\/[A-Za-z0-9_-]{32}$/);
  expect(sent.body.wa_url).toContain("https://wa.me/201012345678?text=");
  expect(sent.body.message).toContain("Indicative offer");
  expect((await post("broker", `/payment/offers/${res.body.offer.id}/send`)).body.url).toBe(sent.body.url);
});

test("an exception waits for a manager: the broker cannot send it, the client link is closed, then approval opens it", async () => {
  const made = (await post("broker", "/payment/offers", { unit: "A-1", price: 5000000, options: [{ plan: plan() }] })).body.offer;
  expect(made).toMatchObject({ status: "needs_approval", reasons: ["price"], can_send: false });
  const no = await post("broker", `/payment/offers/${made.id}/send`);
  expect([no.status, no.body.error]).toEqual([403, "needs_approval"]);
  expect((await post("broker", `/payment/offers/${made.id}/approve`)).status).toBe(403);
  const token = Offers.tokenOf(made.id);
  expect(await Offers.resolveByToken(h.pool, "agency-alpha", token)).toBeNull();
  expect((await read("manager", "/payment/offers?status=needs_approval")).body).toMatchObject({ waiting: 1 });
  expect(await h.query("SELECT 1 FROM notifications WHERE broker_id = $1 AND url = $2", [h.BROKERS.manager.id, `/app/payment/offers/${made.id}`])).toHaveLength(1);
  const ok = await post("manager", `/payment/offers/${made.id}/approve`);
  expect(ok.body.offer).toMatchObject({ status: "ready" });
  expect((await post("manager", `/payment/offers/${made.id}/decline`, { note: "late" })).status).toBe(409);
  expect((await Offers.resolveByToken(h.pool, "agency-alpha", token)).snapshot.price).toBe(5000000);
});

test("other agencies and colleagues cannot read or act on an offer", async () => {
  const made = (await post("broker", "/payment/offers", { unit: "A-1", options: [{ plan: plan() }] })).body.offer;
  for (const who of ["rival", "colleague"]) {
    expect((await read(who, `/payment/offers/${made.id}`)).status).toBe(404);
    expect((await post(who, `/payment/offers/${made.id}/send`)).status).toBe(404);
    expect((await post(who, `/payment/offers/${made.id}/revoke`)).status).toBe(404);
    expect((await read(who, "/payment/offers")).body.items).toEqual([]);
  }
  expect((await read("manager", `/payment/offers/${made.id}`)).status).toBe(200);
});

test("a lead the broker cannot see is refused; a sent offer is on the lead's timeline and leaves with an erase", async () => {
  await h.query("UPDATE agencies SET crm_settings = crm_settings || '{\"brokers_see_all_leads\": false}'::jsonb WHERE id = $1", [h.AGENCY_A]);
  const theirs = (await Leads.captureLead(h.pool, await actor("colleague"), { phones: "01055556666", name: "Client B", lawfulBasis: "consent" })).lead;
  const ref = `L-${String(theirs.ref).padStart(4, "0")}`;
  const no = await post("broker", "/payment/offers", { unit: "A-1", lead: ref, options: [{ plan: plan() }] });
  expect([no.status, no.body.error]).toEqual([404, "lead_not_found"]);
  expect((await read("broker", `/payment/source?unit=A-1&lead=${ref}`)).status).toBe(404);
  const res = await post("colleague", "/payment/offers", { unit: "A-1", lead: ref, options: [{ plan: plan() }] });
  expect(res.body).toHaveProperty("offer");
  const made = res.body.offer;
  expect(made).toMatchObject({ lead: { ref, name: "Client B" }, client_name: "Client B" });
  await post("colleague", `/payment/offers/${made.id}/send`);
  expect(await h.query("SELECT 1 FROM lead_events WHERE lead_id = $1 AND kind = 'payment_offer'", [theirs.id])).toHaveLength(1);
  await h.seedBroker("owner");
  const exported = await Privacy.exportLead(h.pool, await actor("owner"), ref);
  expect(exported.data.payment_offers).toHaveLength(1);
});

test("the client link counts the client's opens only, and a withdrawn offer shows no numbers", async () => {
  const made = (await post("broker", "/payment/offers", { unit: "A-1", options: [{ plan: plan() }] })).body.offer;
  await h.query("UPDATE payment_offers SET created_at = now() - interval '1 minute' WHERE id = $1", [made.id]);
  await post("broker", `/payment/offers/${made.id}/send`);
  await h.query("UPDATE payment_offers SET sent_at = now() - interval '1 minute' WHERE id = $1", [made.id]);
  const token = Offers.tokenOf(made.id);
  const resolved = await Offers.resolveByToken(h.pool, "agency-alpha", token);
  expect(resolved).toMatchObject({ revoked: false, unavailable: false });
  expect(resolved.contact).toMatchObject({ photo: null });
  await h.query("UPDATE brokers SET avatar_path = 'avatars/b.jpg' WHERE id = $1", [h.BROKERS.broker.id]);
  expect((await Offers.resolveByToken(h.pool, "agency-alpha", token)).contact.photo).toContain("avatars/b.jpg");
  // The link stops after 180 days, and so does sending it.
  const later = new Date(Date.now() + 181 * 86400000);
  expect(await Offers.resolveByToken(h.pool, "agency-alpha", token, { now: later })).toBeNull();
  expect(await Offers.send(h.pool, await actor("broker"), made.id, { now: later })).toMatchObject({ error: "link_expired" });
  expect(JSON.stringify([resolved.offer, made])).not.toMatch(/valid_until|expired/);
  expect(JSON.stringify(resolved.snapshot)).not.toMatch(/SENTINEL|01099998888|project:secret|photo_keys/);
  expect(await Offers.resolveByToken(h.pool, "agency-beta", token)).toBeNull();
  const ua = "Mozilla/5.0 (iPhone)";
  expect(await Offers.recordOpen(h.pool, resolved, { userAgent: ua, viewerAgencyId: h.AGENCY_A })).toMatchObject({ counted: false, skipped: "team" });
  expect(await Offers.recordOpen(h.pool, resolved, { userAgent: "WhatsApp/2" })).toMatchObject({ counted: false, skipped: "preview" });
  expect(await Offers.recordOpen(h.pool, resolved, { userAgent: ua })).toMatchObject({ counted: true, alerted: true, opens: 1 });
  expect(await h.query("SELECT url FROM notifications WHERE kind = 'share_opened'")).toEqual([{ url: `/app/links?focus=offer:${made.id}#sent-link` }]);
  expect(await Offers.recordOpen(h.pool, resolved, { userAgent: ua })).toMatchObject({ counted: false });
  // Another visitor in the same seconds is another open.
  expect(await Offers.recordOpen(h.pool, resolved, { userAgent: ua, ip: "203.0.113.7" })).toMatchObject({ counted: true, alerted: false, opens: 2 });
  await Offers.recordPdf(h.pool, resolved, { userAgent: ua });
  await Offers.recordShowing(h.pool, resolved, { userAgent: ua });
  expect((await read("broker", `/payment/offers/${made.id}`)).body.offer).toMatchObject({ opens: 2, pdfs: 1, showings: 1 });
  await post("broker", `/payment/offers/${made.id}/revoke`);
  expect(await Offers.resolveByToken(h.pool, "agency-alpha", token)).toMatchObject({ revoked: true, snapshot: null });
});

test("the sent-link history finds exact lead/unit matches and keeps stopped links in scope", async () => {
  const broker = await actor("broker");
  const { lead } = await Leads.captureLead(h.pool, broker, { name: "Sent History Client", phones: "01065271234" });
  const leadRef = `L-${lead.ref}`;
  const [listing] = await h.query("SELECT * FROM listings WHERE agency_id = $1 AND code = 'A-1'", [broker.agency_id]);
  await Share.createShareLink(h.pool, broker, listing, { channel: "whatsapp", leadId: lead.id });
  const [{ token_hash: unitHash }] = await h.query("SELECT token_hash FROM share_links WHERE lead_id = $1", [lead.id]);
  await Share.createShareLink(h.pool, broker, listing, { channel: "web" });
  const made = (await post("broker", "/payment/offers", { unit: "A-1", lead: leadRef, options: [{ plan: plan() }] })).body.offer;
  const draft = (await post("broker", "/payment/offers", { unit: "A-1", lead: leadRef, options: [{ plan: plan() }] })).body.offer;
  await post("broker", `/payment/offers/${made.id}/send`);

  const comparison = await Compare.createCompareLink(h.pool, broker, ["RS-1", "A-1"], { lead: leadRef });
  expect(comparison.ok).toBe(true);
  await h.query("UPDATE compare_links SET created_at = now() - interval '12 days' WHERE lead_id = $1", [lead.id]);
  const resolved = await Compare.resolveCompareLink(h.pool, "agency-alpha", comparison.token);
  const compareFocus = `compare:${resolved.link.token_hash}`;
  expect(await Compare.recordOpen(h.pool, resolved, { userAgent: "Mozilla/5.0 (iPhone)" })).toEqual({ counted: true, alerted: true });
  expect(await h.query("SELECT url FROM notifications WHERE url = $1", [`/app/links?focus=${compareFocus}#sent-link`])).toHaveLength(1);

  const scoped = `/opened-links?unified=1&unit=A-1&leadRef=${leadRef}`;
  const history = await read("broker", scoped);
  expect(history.status).toBe(200);
  expect(history.body).toMatchObject({ total: 3, page: 0, pages: 1, summary: { total: 3, opened: 1, never: 2, stopped: 0 } });
  expect(history.body.rows.map((row) => row.id).sort()).toEqual([unitHash, resolved.link.token_hash, made.id].sort());
  expect(history.body.rows.find((row) => row.kind === "compare").codes).toEqual(["RS-1", "A-1"]);
  expect((await read("broker", `/opened-links?unified=1&focus=offer:${draft.id}`)).body.total).toBe(0);
  for (const q of ["Sent%20History", "%2B201065271234", leadRef]) expect((await read("broker", `${scoped}&q=${q}`)).body.total).toBe(3);
  expect((await read("broker", `${scoped}&kind=compare&q=RS-1`)).body.total).toBe(1);
  expect((await read("broker", `${scoped}&kind=compare&q=RS-2`)).body.total).toBe(0);

  const focused = `/opened-links?unified=1&focus=${compareFocus}&days=7&q=unrelated&status=never`;
  expect((await read("broker", focused)).body.rows).toMatchObject([{ kind: "compare", open_count: 1, can_stop: true }]);
  expect((await read("colleague", focused)).body.total).toBe(0);
  expect((await read("rival", focused)).body.total).toBe(0);
  expect((await read("manager", focused)).body.total).toBe(1);

  expect((await post("broker", `/opened-links/${resolved.link.token_hash}/revoke`)).status).toBe(200);
  expect((await post("broker", `/opened-links/${unitHash}/revoke`)).status).toBe(200);
  expect((await read("broker", `${scoped}&status=stopped`)).body).toMatchObject({ total: 2, summary: { total: 3, stopped: 2 } });
  expect((await read("broker", `/opened-links/${unitHash}/opens?unified=1`)).status).toBe(200);
  expect((await read("broker", `/opened-links/${unitHash}/opens`)).status).toBe(404);
  expect((await read("broker", `/opened-links?leadRef=${leadRef}`)).body.total).toBe(0);

  expect((await post("broker", `/payment/offers/${made.id}/revoke`)).status).toBe(200);
  expect((await read("broker", `/opened-links?unified=1&focus=offer:${made.id}`)).body.rows).toMatchObject([
    { state: "stopped", can_stop: false, can_view_offer: true }
  ]);
});

test("sent-link histories hide recipient details and exclude them from search when the lead is inaccessible", async () => {
  const broker = await actor("broker");
  const colleague = await actor("colleague");
  const { lead } = await Leads.captureLead(h.pool, colleague, { name: "Hidden Sent Client", phones: "01065270567" });
  const [listing] = await h.query("SELECT * FROM listings WHERE agency_id = $1 AND code = 'USD-1'", [broker.agency_id]);
  await Share.createShareLink(h.pool, broker, listing, { recipient: { leadId: lead.id, phone: lead.phone_e164 }, note: "Hidden Sent Client" });
  const path = "/opened-links?unified=1&unit=USD-1";
  const history = await read("broker", path);
  expect(history.body.rows).toMatchObject([{ lead_id: null, recipient_phone: null, note: null, lead: { hidden: true, name: null, phone: null, ref: null } }]);
  for (const q of ["Hidden%20Sent", "01065270567", `L-${lead.ref}`]) {
    expect((await read("broker", `${path}&q=${q}`)).body.total).toBe(0);
    expect((await read("manager", `${path}&q=${q}`)).body.total).toBe(1);
    expect((await read("broker", `/opened-links?q=${q}`)).body.total).toBe(0);
    expect((await read("manager", `/opened-links?q=${q}`)).body.total).toBe(1);
  }
  expect((await read("broker", "/opened-links?q=USD-1")).body.rows).toMatchObject([
    { lead_id: null, lead_ref: null, lead_name: null, lead_phone: null, recipient_phone: null, note: null, lead: { hidden: true } }
  ]);
});

test("the offer's PDF is a PDF", async () => {
  const made = (await post("broker", "/payment/offers", { unit: "A-1", options: [{ plan: plan() }] })).body.offer;
  const out = await Offers.pdf(h.pool, await actor("broker"), made.id);
  expect(out.pdf.slice(0, 5).toString()).toBe("%PDF-");
});

test("by client's budget: what fits, what is near, never another agency's", async () => {
  const res = await read("broker", "/payment/fit?down=600000&installment=57000&frequency=monthly");
  expect(res.status).toBe(200);
  expect(res.body.fits.map((c) => c.code)).toEqual(["A-1"]);
  expect(res.body.fits[0]).toMatchObject({ currency: "EGP", over: { down: 0, monthly: 0 }, result: { down: 600000, monthly: 56250 } });
  const near = await read("broker", "/payment/fit?down=550000&installment=57000");
  expect(near.body).toMatchObject({ fits: [], near: [{ code: "A-1", over: { down: 50000, monthly: 0 } }] });
  expect(JSON.stringify(res.body)).not.toMatch(/B-1|USD-1/);
  expect((await read("broker", "/payment/fit?down=abc&installment=1")).status).toBe(422);
});

test("a project offer carries its unit types on a chosen price", async () => {
  const admin = await actor("admin");
  const project = (await Catalogue.saveProject(h.pool, admin, { name: "Badya", delivery_year: "2028" })).project;
  await Catalogue.savePlan(h.pool, admin, project.id, { name: "5/7", down_payment_pct: "5", years: "7" });
  await h.insertListing({ code: "P-1", project_id: project.id, price_value: 4000000, property_type: "studio", bedrooms: 0, area_value: 50 });
  const src = (await read("broker", `/payment/source?project=${project.id}`)).body;
  expect(src.types).toEqual([{ type: "studio", rooms: 1, count: 1, from: 4000000, area_min: 50, area_max: 50 }]);
  const res = await post("broker", "/payment/offers", { project: project.id, price: 4000000, options: [{ key: src.plans[0].key, plan: src.plans[0].plan }] });
  expect(res.body.offer).toMatchObject({ kind: "project", status: "ready", title: "Badya", code: null });
});

// Last: it adds a unit that the budget search above must not see.
test("a discount, lower maintenance or a dropped payment needs approval on a developer unit", async () => {
  await h.insertListing({ code: "C-1", price_value: 6000000, inventory_type: "primary_unit", payment_terms: { plans: [{ down_payment_pct: 10, years: 8, maintenance_pct: 8, delivery_pct: 10, milestones: [{ pct: 5, due_after_months: 12 }] }] } });
  const source = (await read("broker", "/payment/source?unit=C-1")).body;
  const own = source.plans[0];
  const reasons = async (option) => (await post("broker", "/payment/quote", { unit: "C-1", options: [option] })).body.exceptions[0];
  expect(await reasons({ key: own.key, plan: own.plan })).toEqual([]);
  expect(await reasons({ key: own.key, plan: { ...own.plan, discount_pct: 5 } })).toEqual(["discount"]);
  expect(await reasons({ plan: plan({ discount_pct: 5 }) })).toEqual(["discount"]);
  expect(await reasons({ key: own.key, plan: { ...own.plan, maintenance_pct: 4 } })).toEqual(["maintenance"]);
  expect(await reasons({ key: own.key, plan: { ...own.plan, delivery_pct: 0 } })).toEqual(["terms"]);
  expect(await reasons({ key: own.key, plan: { ...own.plan, milestones: [] } })).toEqual(["terms"]);
});
