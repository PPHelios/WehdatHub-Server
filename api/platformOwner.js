// api/platformOwner.js — The platform owner's dashboard for the app: Today, Agencies, Money, Growth, Quality, Problems and targets.
// Platform owner only (OWNER_BROKER_IDS); everyone else gets the ordinary 404. The older platform calls are in api/more.js.
"use strict";

const Today = require("../services/ownerToday");
const Insight = require("../services/ownerInsight");
const Money = require("../services/ownerMoney");
const Growth = require("../services/ownerGrowth");
const Quality = require("../services/ownerQuality");
const Problems = require("../services/ownerProblems");
const OwnerAgencies = require("../services/ownerAgencies");
const Dash = require("../services/dashboards");
const Signup = require("../services/signup");
const Credits = require("../services/credits");
const Referrals = require("../services/referrals");
const Billing = require("../services/billing");
const Switches = require("../services/platformSwitches");
const Support = require("../services/ownerSupport");
const SupportDesk = require("../services/support");
const Backups = require("../services/backupStatus");
const BillingNotices = require("../services/billingNotices");
const WaUsage = require("../services/waUsage");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const answer = (res, r) => (r.error ? res.status(r.error === "not_found" ? 404 : 422).json({ error: r.error, ...(r.field ? { field: r.field } : {}) }) : res.json(r));
const NOT_FOUND = { error: "not_found" };

function register(api, { pool }) {
  const platform = (req, res, next) => (Dash.isOwner(req.session.broker) ? next() : res.status(404).json(NOT_FOUND));

  api.get("/platform/today", platform, async (req, res) => res.json(await Today.load(pool)));
  api.get("/platform/agencies", platform, async (req, res) => res.json(await Insight.list(pool, { filter: String(req.query.filter || "all"), q: String(req.query.q || "").slice(0, 80) })));
  api.get("/platform/money", platform, async (req, res) => {
    const [money, renewals, expired] = await Promise.all([Money.load(pool), Billing.renewalsDue(pool), Billing.expiredPayments(pool)]);
    res.json({
      ...money,
      renewals: renewals.map((r) => ({ id: r.id, name: r.name, plan: r.plan, until: r.until, egp: r.egp })),
      expired: expired.map((p) => ({ id: String(p.id), agencyId: p.agency_id, agencyName: p.agency_name, amountEgp: p.amount_egp }))
    });
  });
  api.get("/platform/growth", platform, async (req, res) => res.json(await Growth.load(pool)));
  api.get("/platform/quality", platform, async (req, res) => res.json(await Quality.load(pool)));
  api.get("/platform/settings", platform, async (req, res) => res.json(await Today.settings(pool)));
  api.post("/platform/targets", platform, async (req, res) => answer(res, await Today.saveTargets(pool, req.session.broker, req.body)));
  api.post("/platform/whatsapp-auth", platform, async (req, res) => {
    const body = req.body || {};
    const prev = await WaUsage.setting(pool);
    const nextEnabled = typeof body.enabled === "boolean" ? body.enabled : prev?.enabled === true;
    const nextOver = typeof body.allowOverCap === "boolean" ? body.allowOverCap : prev?.allowOverCap === true;
    await WaUsage.setSwitch(pool, nextEnabled, req.session.broker.id, { allowOverCap: nextOver });
    return res.json({ ok: true });
  });

  api.get("/platform/problems", platform, async (req, res) => {
    const kind = ["error", "report", "slow"].includes(req.query.kind) ? req.query.kind : null;
    res.json(await Problems.list(pool, { state: req.query.state === "closed" ? "closed" : "open", kind }));
  });
  api.post("/platform/problems/state", platform, async (req, res) => answer(res, await Problems.setState(pool, req.session.broker, { key: req.body?.key, state: req.body?.state, reply: req.body?.reply })));

  api.post("/platform/agencies/:id/test", platform, async (req, res) => {
    if (!UUID.test(req.params.id)) return answer(res, NOT_FOUND);
    if (typeof req.body?.on !== "boolean") return answer(res, { error: "invalid", field: "on" });
    return answer(res, await OwnerAgencies.setTest(pool, req.session.broker, req.params.id, req.body.on));
  });
  // What waits for the owner: new sign-ups, extra-credit requests and referral rewards.
  api.get("/platform/approvals", platform, async (req, res) => {
    const [signups, requests, { waiting }] = await Promise.all([Signup.pending(pool), Credits.pendingRequests(pool), Referrals.overview(pool)]);
    res.json({
      signups: signups.map((a) => ({ id: a.id, name: a.name, person: a.broker_name, phone: a.phone_number, at: a.signed_up_at })),
      creditRequests: requests.map((r) => ({ id: r.id, agencyId: r.agency_id, agencyName: r.agency_name, person: r.broker_name, credits: r.credits, note: r.note, at: r.created_at })),
      referrals: waiting.map((w) => ({ id: w.id, referrerName: w.referrer_name, name: w.name }))
    });
  });
  const decisions = (req) => ["approve", "reject"].includes(req.params.decision);
  api.post("/platform/signups/:id/:decision", platform, async (req, res) => {
    if (!UUID.test(req.params.id) || !decisions(req)) return answer(res, NOT_FOUND);
    const r = req.params.decision === "approve" ? await Signup.approve(pool, req.params.id) : await Signup.reject(pool, req.params.id);
    if (r.error) return answer(res, r);
    return res.json({ ok: true, url: r.url || null, phone: r.broker?.phone_number || null });
  });
  api.post("/platform/credit-requests/:id/:decision", platform, async (req, res) => {
    if (!/^\d{1,9}$/.test(req.params.id) || !decisions(req)) return answer(res, NOT_FOUND);
    const r = await Credits.decideRequest(pool, Number(req.params.id), { approve: req.params.decision === "approve" });
    if (r.error) return answer(res, r);
    await BillingNotices.creditRequestDecided(pool, r.request).catch((e) => console.warn("Credit request notice failed:", e.message));
    return res.json({ ok: true });
  });
  api.post("/platform/referrals/:id/:decision", platform, async (req, res) => {
    if (!UUID.test(req.params.id) || !decisions(req)) return answer(res, NOT_FOUND);
    if (req.params.decision === "reject") return answer(res, await Referrals.declineReward(pool, req.params.id));
    const r = await Referrals.approveReward(pool, req.params.id);
    if (r.error) return answer(res, r);
    await BillingNotices.referralApproved(pool, r).catch((e) => console.warn("Referral notice failed:", e.message));
    return res.json({ ok: true });
  });
  api.post("/platform/agencies/:id/credits", platform, async (req, res) => {
    if (!UUID.test(req.params.id)) return answer(res, NOT_FOUND);
    return answer(res, await Credits.grant(pool, req.params.id, req.body?.credits));
  });
  api.post("/platform/agencies/:id/seats", platform, async (req, res) => {
    if (!UUID.test(req.params.id)) return answer(res, NOT_FOUND);
    const r = await OwnerAgencies.addExtraSeats(pool, req.session.broker, req.params.id, req.body?.seats);
    return r.error ? answer(res, r) : res.json({ ok: true, extraSeats: r.extraSeats, amountEgp: r.payment.amount_egp });
  });

  api.get("/platform/payments/:id/proof", platform, async (req, res) => {
    if (!/^\d{1,12}$/.test(req.params.id)) return res.status(404).json(NOT_FOUND);
    const proof = await Billing.proofOf(pool, Number(req.params.id));
    if (!proof) return res.status(404).json(NOT_FOUND);
    return res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" }).type(proof.mime).send(proof.bytes);
  });

  // What the website's owner pages do that the app does too.
  const onAgency = (path, run) => api.post(`/platform/agencies/:id/${path}`, platform, async (req, res) => {
    if (!UUID.test(req.params.id)) return answer(res, NOT_FOUND);
    if (req.params.person !== undefined && !UUID.test(req.params.person)) return answer(res, NOT_FOUND);
    const r = await run(req.params.id, { ...(req.body || {}), ...(req.params.person ? { person: req.params.person } : {}) }, req.session.broker);
    return r.error ? answer(res, r) : res.json({ ok: true });
  });
  onAgency("extend-trial", (id, body) => Billing.extendTrial(pool, id, body.days));
  onAgency("extend-grace", (id, body) => Billing.extendGrace(pool, id, body.days));
  onAgency("price-lock", (id, body, owner) => OwnerAgencies.setPriceLock(pool, owner, id, body.on === true));
  onAgency("founding", (id, body, owner) => OwnerAgencies.setFounding(pool, owner, id, body.on === true));
  onAgency("leave-reason", (id, body, owner) => OwnerAgencies.setLeaveReason(pool, owner, id, body.reason || null));
  const onPayment = (path, run) => api.post(`/platform/payments/:id/${path}`, platform, async (req, res) => {
    if (!/^\d{1,12}$/.test(req.params.id)) return answer(res, NOT_FOUND);
    const r = await run(Number(req.params.id), req.session.broker);
    return r.error ? answer(res, r) : res.json({ ok: true });
  });
  onPayment("undo", (id, owner) => OwnerAgencies.undoPayment(pool, owner, id));
  onPayment("reopen", (id) => Billing.reopenPayment(pool, id));

  onAgency("message", async (id, body, owner) => OwnerAgencies.announce(pool, owner, { title: body.title, body: body.body, agencyId: id }));
  api.get("/platform/service", platform, async (_req, res) => res.json({ ...(await Switches.state(pool)), backup: await Backups.lastBackup() }));
  api.post("/platform/service", platform, async (req, res) => {
    return answer(res, await Switches.save(pool, req.body || {}));
  });

  onPayment("refund", (id, owner) => Support.refund(pool, owner, id));
  onAgency("people/:person/sign-out", (id, body, owner) => Support.signOut(pool, owner, id, String(body.person || "")));
  onAgency("people/:person/phone", (id, body, owner) => Support.setPhone(pool, owner, id, String(body.person || ""), body.phone));

  api.post("/platform/agencies/:id/source", platform, async (req, res) => {
    if (!UUID.test(req.params.id)) return answer(res, NOT_FOUND);
    if (req.body?.source === undefined) return answer(res, { error: "invalid", field: "source" });
    return answer(res, await OwnerAgencies.setSource(pool, req.session.broker, req.params.id, req.body.source));
  });

  // Support desk (tickets, search/autocomplete, labels, 4h overdue KPIs, weekly/monthly/yearly trends).
  api.get("/platform/support/summary", platform, async (_req, res) => res.json(await SupportDesk.summary(pool)));
  api.get("/platform/support/trends", platform, async (req, res) => res.json(await SupportDesk.trends(pool, String(req.query.period || "weekly"))));
  api.get("/platform/support/autocomplete", platform, async (req, res) => res.json({ items: await SupportDesk.autocomplete(pool, String(req.query.q || "")) }));
  api.get("/platform/support", platform, async (req, res) => {
    res.json(await SupportDesk.listForOwner(pool, {
      status: String(req.query.status || "open"),
      label: String(req.query.label || ""),
      q: String(req.query.q || "").slice(0, 80),
      overdueOnly: req.query.overdue === "1" || req.query.overdue === "true",
      limit: req.query.limit,
      offset: req.query.offset
    }));
  });
  api.get("/platform/support/:id", platform, async (req, res) => {
    const out = await SupportDesk.getForOwner(pool, req.params.id);
    return out ? res.json(out) : res.status(404).json(NOT_FOUND);
  });
  api.post("/platform/support/:id/reply", platform, async (req, res) => {
    const r = await SupportDesk.addOwnerReply(pool, req.session.broker, req.params.id, {
      body: req.body?.body,
      status: req.body?.status
    });
    return r.error ? answer(res, r) : res.status(201).json(r);
  });
  api.patch("/platform/support/:id", platform, async (req, res) => {
    const r = await SupportDesk.updateTicket(pool, req.session.broker, req.params.id, {
      status: req.body?.status,
      labels: req.body?.labels,
      snoozedUntil: req.body?.snoozedUntil
    });
    return r.error ? answer(res, r) : res.json(r);
  });
}

module.exports = { register };
