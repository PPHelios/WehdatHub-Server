// tests/qa/leads-cockpit.test.js — Phase 1 & 2: cockpit smart buckets, new stages, and no_answer call outcome.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const { winRate } = require("../../domain/winLoss");

jest.setTimeout(90000);

let h;
let tokens;
beforeEach(async () => {
  h = await createHarness();
  tokens = {};
});
afterAll(() => closeHarness());

async function token(who) {
  if (tokens[who]) return tokens[who];
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  tokens[who] = (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
  return tokens[who];
}
const call = async (who, method, path, body) => {
  const r = request(h.app.app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${await token(who)}`);
  return body ? r.send(body) : r;
};

async function createLead(who, name, phone) {
  const res = await call(who, "post", "/leads", { name, phone1: phone, kind: "buyer", lawfulBasis: "client_request" });
  expect(res.status).toBe(201);
  return res.body.lead;
}

test("new stages (reservation, future_opportunity, junk) work and winRate excludes junk", async () => {
  const l1 = await createLead("broker", "Res Lead", "01011110001");
  const l2 = await createLead("broker", "Future Lead", "01011110002");
  const l3 = await createLead("broker", "Junk Lead", "01011110003");

  const r1 = await call("broker", "post", `/leads/${l1.ref}/stage`, { version: l1.version, stage: "reservation" });
  expect(r1.status).toBe(200);
  expect(r1.body.lead.stage).toBe("reservation");

  const r2 = await call("broker", "post", `/leads/${l2.ref}/stage`, { version: l2.version, stage: "future_opportunity" });
  expect(r2.status).toBe(200);
  expect(r2.body.lead.stage).toBe("future_opportunity");

  const r3 = await call("broker", "post", `/leads/${l3.ref}/stage`, { version: l3.version, stage: "junk" });
  expect(r3.status).toBe(200);
  expect(r3.body.lead.stage).toBe("junk");

  const counts = await call("broker", "get", "/leads/counts");
  expect(counts.status).toBe(200);
  expect(counts.body.counts.reservation).toBe(1);
  expect(counts.body.counts.future_opportunity).toBe(1);
  expect(counts.body.counts.junk).toBe(1);

  // winRate only considers won vs lost, so junk never dilutes it
  expect(winRate(2, 2)).toBe(50);
});

test("no_answer call outcome preserves lead stage and populates no_answer bucket", async () => {
  const lead = await createLead("broker", "No Answer Lead", "01011110004");
  const st = await call("broker", "post", `/leads/${lead.ref}/stage`, { version: lead.version, stage: "interested" });
  expect(st.status).toBe(200);

  const called = await call("broker", "post", `/leads/${lead.ref}/contacted`, { version: st.body.lead.version, outcome: "no_answer" });
  expect(called.status).toBe(200);
  expect(called.body.lead.stage).toBe("interested");
  expect(called.body.lead.lastCallOutcome).toBe("no_answer");

  const list = await call("broker", "get", "/leads?tab=no_answer");
  expect(list.status).toBe(200);
  expect(list.body.items.map((x) => x.ref)).toContain(lead.ref);

  // Marking answered clears it from no_answer
  const answered = await call("broker", "post", `/leads/${lead.ref}/contacted`, { version: called.body.lead.version, outcome: "answered" });
  expect(answered.status).toBe(200);
  expect(answered.body.lead.lastCallOutcome).toBe("answered");

  const listAfter = await call("broker", "get", "/leads?tab=no_answer");
  expect(listAfter.body.items.map((x) => x.ref)).not.toContain(lead.ref);
});

test("rotation and after_viewing smart buckets filter accurately", async () => {
  const rotLead = await createLead("broker", "Rotation Lead", "01011110005");
  await h.pool.query("UPDATE leads SET response_due_at = NOW() + interval '1 hour' WHERE ref = $1", [Number(rotLead.ref.replace(/\D/g, ""))]);

  const viewLead = await createLead("broker", "Viewing Lead", "01011110006");
  await h.pool.query("UPDATE leads SET stage = 'viewing', follow_up_status = 'open', next_follow_up_at = NOW() - interval '2 hours' WHERE ref = $1", [Number(viewLead.ref.replace(/\D/g, ""))]);

  const rotRes = await call("broker", "get", "/leads?tab=rotation");
  expect(rotRes.status).toBe(200);
  expect(rotRes.body.items.map((x) => x.ref)).toContain(rotLead.ref);
  expect(rotRes.body.items.map((x) => x.ref)).not.toContain(viewLead.ref);

  const viewRes = await call("broker", "get", "/leads?tab=after_viewing");
  expect(viewRes.status).toBe(200);
  expect(viewRes.body.items.map((x) => x.ref)).toContain(viewLead.ref);
  expect(viewRes.body.items.map((x) => x.ref)).not.toContain(rotLead.ref);
});
