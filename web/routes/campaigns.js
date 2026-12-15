// web/routes/campaigns.js — "Campaigns" (managers, /app/campaigns): add a campaign (platform, dates, total cost), see spend,
// leads, deals and cost per lead/deal per campaign and platform over any period, with filters (services/campaigns.js).
"use strict";

const Campaigns = require("../../services/campaigns");
const V = require("../views/campaigns");
const { html } = require("../html");
const { L } = require("../../lib/copy");

const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const many = (v) => [].concat(v ?? []).filter(Boolean);
const FIELDS = { name: "name", platform: "platform", start_date: "startDate", end_date: "endDate", cost: "cost", note: "note" };
const toInput = (b = {}) => Object.fromEntries(Object.entries(FIELDS).map(([form, key]) => [key, b[form]]));
const toForm = (c) => ({ name: c.name, platform: c.platform, start_date: c.startDate, end_date: c.endDate || "", cost: c.cost, note: c.note || "" });

function register(web, { pool, page }) {
  const forbidden = (res, lang) => res.status(403).type("text/plain").send(L(lang, "للمديرين بس", "Managers only"));
  const bad = (lang, code) => html`<p class="card notice bad" role="alert">❌ ${V.errorText(code, lang)}</p>`;
  const ok = (text) => html`<p class="card notice ok" role="status">✅ ${text}</p>`;

  async function render(req, res, { notice = null, values = {}, error = null, status = 200 } = {}) {
    const lang = langOf(req);
    const q = req.query;
    const actor = req.session.broker;
    const r = await Campaigns.report(pool, actor, { from: q.from, to: q.to, platforms: many(q.platform), campaignIds: many(q.campaign) });
    if (!r) return forbidden(res, lang);
    const all = await Campaigns.list(pool, actor);
    const form = { error, html: V.campaignForm({ lang, v: values, submit: L(lang, "ضيف الحملة", "Add the campaign"), error: error ? V.errorText(error, lang) : null }) };
    return page(req, res, { title: L(lang, "الحملات", "Campaigns"), nav: "campaigns", body: html`<div class="report-workspace">${V.analyticsPage({ r, all, lang, notice, form })}</div>` }, status);
  }

  web.get("/campaigns", (req, res) => render(req, res, { notice: req.query.saved === "1" ? ok(L(langOf(req), "الحملة اتحفظت.", "Campaign saved.")) : req.query.deleted === "1" ? ok(L(langOf(req), "الحملة اتمسحت.", "Campaign deleted.")) : null }));

  web.post("/campaigns", async (req, res) => {
    const lang = langOf(req);
    const r = await Campaigns.create(pool, req.session.broker, toInput(req.body));
    if (r.error === "forbidden") return forbidden(res, lang);
    if (r.error) return render(req, res, { values: req.body, error: r.error, status: 400 });
    return res.redirect(303, `/app/campaigns/${r.campaign.id}?saved=1`);
  });

  async function detail(req, res, { notice = null, error = null, values = null, status = 200 } = {}) {
    const lang = langOf(req);
    const d = await Campaigns.detail(pool, req.session.broker, req.params.id);
    if (!d) return forbidden(res, lang);
    if (d.error) return res.status(404).type("text/plain").send(L(lang, "الحملة مش موجودة", "Campaign not found"));
    const form = V.campaignForm({ lang, v: values || toForm(d.campaign), action: `/app/campaigns/${d.campaign.id}`, submit: L(lang, "احفظ", "Save"), error: error ? V.errorText(error, lang) : null });
    return page(req, res, { title: d.campaign.name, nav: "campaigns", body: html`<div class="report-workspace">${V.detailPage({ d, lang, notice, form })}</div>` }, status);
  }

  web.get("/campaigns/:id", (req, res) => detail(req, res, { notice: req.query.saved === "1" ? ok(L(langOf(req), "الحملة اتحفظت.", "Campaign saved.")) : null }));

  web.post("/campaigns/:id", async (req, res) => {
    const lang = langOf(req);
    const r = await Campaigns.update(pool, req.session.broker, req.params.id, toInput(req.body));
    if (r.error === "forbidden") return forbidden(res, lang);
    if (r.error === "not_found") return res.status(404).type("text/plain").send(L(lang, "الحملة مش موجودة", "Campaign not found"));
    if (r.error) return detail(req, res, { error: r.error, values: req.body, status: 400 });
    return res.redirect(303, `/app/campaigns/${req.params.id}?saved=1`);
  });

  web.post("/campaigns/:id/delete", async (req, res) => {
    const lang = langOf(req);
    const r = await Campaigns.remove(pool, req.session.broker, req.params.id);
    if (r.error === "forbidden") return forbidden(res, lang);
    if (r.error) return res.status(404).type("text/plain").send(L(lang, "الحملة مش موجودة", "Campaign not found"));
    return res.redirect(303, "/app/campaigns?deleted=1");
  });
}

module.exports = { register };
