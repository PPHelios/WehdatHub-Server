// web/routes/usage.js — "My usage": WhatsApp message credits this month (mine, the agency's; managers: per broker, caps)
"use strict";

const Kit = require("../views/kit");

const Credits = require("../../lib/credits");
const UnitCode = require("../../domain/unitCode");
const { MANAGER_ROLES, isAgencyOwner } = require("../../lib/authz");
const Switches = require("../../services/aiSwitches");
const PhotoSort = require("../../services/photoSort");
const Billing = require("../../services/billing");
const AiCredits = require("../../services/credits");
const { creditTable } = require("../views/credits");
const AiLog = require("../../services/aiUsageLog");
const Fx = require("../../services/fx");
const FxDomain = require("../../domain/fx");
const Dash = require("../../services/dashboards");
const { html } = require("../html");
const { switchField, choiceField } = require("../views/switches");
const AiLimits = require("../../services/aiUserLimits");
const { tabs } = require("../views/tabs");
const { panelTabs } = require("../views/tabs");
const Ui = require("../views/ui");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const isManager = (b) => MANAGER_ROLES.includes(String(b.role || "").toLowerCase());

const ACTIONS = {
  search: ["بحث", "Search"],
  add_unit: ["إضافة وحدة", "Add a unit"],
  edit: ["تعديل", "Edit"],
  quick_update: ["تحديث سريع", "Quick update"],
  flyer: ["فلاير", "Flyer"],
  client_copy: ["نص الليد", "Client copy"],
  crm: ["الليدز", "Clients (CRM)"],
  notification: ["تنبيهات", "Notifications"],
  other: ["أخرى", "Other"]
};
const actionLabel = (a, lang) => (ACTIONS[a] || ACTIONS.other)[lang === "en" ? 1 : 0];
const optInt = (v) => {
  const n = parseInt(v, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** F24: the AI use log with its filters and the Excel link. base = the page's path. */
function aiLogPage(lang, log, filters, base, title, balance = null) {
  const q = (extra = {}) => {
    const p = new URLSearchParams(Object.entries({ month: log.month, broker: filters.brokerId || "", feature: filters.feature || "", ...extra }).filter(([, v]) => v));
    return p.toString();
  };
  const KIND = { text: ["نص", "Text"], voice: ["فويس", "Voice"], page: ["صفحة", "Page"] };
  const T = (ar, en) => L(lang, ar, en);
  const left = balance ? Math.max(0, balance.limit - balance.used) : null;
  const byFeature = [...log.rows.reduce((m, r) => m.set(r.feature, (m.get(r.feature) || 0) + Number(r.credits || 0)), new Map())]
    .map(([f, v]) => ({ label: AiLog.featureLabel(f, lang), value: v, text: String(v) }))
    .sort((x, y) => y.value - x.value)
    .slice(0, 8);
  return html`${Kit.pageHeading({ title })}
<form method="get" action="${base}" class="ui-card ui-filter" data-ai-log-filter>
  <label class="ui-field"><span>${T("الشهر", "Month")}</span><input type="month" name="month" value="${log.month}" dir="ltr"></label>
  <label class="ui-field"><span>${T("المستخدم", "User")}</span><select name="broker"><option value="">${T("الكل", "Everyone")}</option>${log.brokers.map((b) => html`<option value="${b.id}"${filters.brokerId === b.id ? html` selected` : ""}>${b.name}</option>`)}</select></label>
  <label class="ui-field"><span>${T("الخاصية", "Feature")}</span><select name="feature"><option value="">${T("الكل", "All")}</option>${log.features.map((f) => html`<option value="${f}"${filters.feature === f ? html` selected` : ""}>${AiLog.featureLabel(f, lang)}</option>`)}</select></label>
  ${Kit.button({ type: "submit", variant: "quiet", label: T("عرض", "Show") })}
  ${Kit.button({ href: `${base}.xlsx?${q()}`, variant: "quiet", cls: "ui-filter-link", icon: "spreadsheet", label: T("إكسيل", "Excel"), attrs: { "data-ai-log-export": "" } })}
</form>
<section class="ui-card ui-usage" data-ai-log-totals-card>
  <div class="ui-kpis ui-kpis-wrap">${Ui.kpi({ label: T("نص", "Text"), value: log.totals.text })}${Ui.kpi({ label: T("فويس", "Voice"), value: log.totals.voice })}${Ui.kpi({ label: T("صفحات", "Pages"), value: log.totals.page })}</div>
  <p class="ui-muted" data-ai-log-totals>${T(`نص: ${log.totals.text} · فويس: ${log.totals.voice} · صفحات: ${log.totals.page}`, `Text: ${log.totals.text} · Voice: ${log.totals.voice} · Pages: ${log.totals.page}`)}</p>
  <div class="ui-prog" data-ai-log-credits><span>${T(`الفلتر الحالي: ${log.totals.credits} رصيد`, `Filtered log: ${log.totals.credits}`)}</span>${balance ? html` · <b dir="ltr">${T("رصيد الشركة:", "Pool:")} ${balance.used} / ${balance.limit}</b>` : ""}${balance ? html`<progress aria-label="${T("الرصيد المستخدم", "Credits used")}" max="${balance.limit}" value="${Math.min(balance.used, balance.limit)}"></progress>` : ""}</div>
  ${balance ? html`<p class="ui-muted">${T(`المتبقي ${left}`, `${left} left`)}</p>` : ""}
  <p class="ui-muted">${T("كل عملية بالذكاء الاصطناعي بتاخد رصيد من رصيد الشركة الشهري.", "Every AI action uses credits from the agency's monthly pool.")}</p>
</section>
${byFeature.length > 1 ? html`<section class="ui-card"><div class="ui-card-head"><h2>${T("الرصيد لكل خاصية", "Credits per feature")}</h2></div>${Ui.hbars(byFeature, { title: T("الرصيد لكل خاصية", "Credits per feature"), name: "ai-log-features", heads: [T("الخاصية", "Feature"), T("الرصيد", "Credits")], lang })}</section>` : ""}
<section class="ui-card">
  ${log.rows.length
    ? Ui.table({
        head: [T("الوقت", "Time"), T("المستخدم", "User"), T("الخاصية", "Feature"), T("اتحسب من", "Counted as"), T("الرصيد", "Credits")],
        body: html`${log.rows.map((r) => html`<tr data-ai-row="${r.feature}"><td class="primary" dir="ltr">${AiLog.cairoTime(r.at)}</td><td data-label="${T("المستخدم", "User")}">${r.broker}</td><td data-label="${T("الخاصية", "Feature")}">${AiLog.featureLabel(r.feature, lang)}</td><td data-label="${T("اتحسب من", "Counted as")}">${KIND[r.kind][lang === "en" ? 1 : 0]}</td><td class="num" data-label="${T("الرصيد", "Credits")}">${r.credits}</td></tr>`)}`
      })
    : html`<div class="ui-empty"><p>${T("مفيش استهلاك في الفترة دي.", "No use in this period.")}</p></div>`}
</section>`;
}

/**
 * AI use per person (spec-web.md sections 4 and 4b). Every person sees their own standing; managers and the owner also see
 * everyone's use. Only the owner changes the settings, or a manager when the owner allowed it; brokers never see the controls.
 */
function aiLimitSections(lang, broker, lim, query = {}) {
  const owner = isAgencyOwner(broker);
  const manager = isManager(broker);
  const m = lim.mine;
  const T = (ar, en) => L(lang, ar, en);
  const capped = lim.mode === "per_user" && m.allowance != null;
  const mineCard = html`<section class="ui-card ui-usage" data-ai-mine data-ai-mode="${lim.mode}">
  <div class="ui-card-head"><h2>${T("استهلاكي للذكاء الاصطناعي", "My AI use")}</h2>${capped ? html`<span class="ui-dot ${m.used >= m.allowance ? "bad" : "ok"}">${m.used >= m.allowance ? T("وصلت للحد", "At your limit") : T("في الحد", "Within limit")}</span>` : ""}</div>
  ${lim.mode === "per_user"
    ? m.allowance == null
      ? html`<p>${T(`مفيش حد شخصي ليك. استهلكت ${m.used} الشهر ده.`, `You have no personal limit. Used ${m.used} this month.`)}</p>`
      : html`<p data-ai-own-limit><strong>${T(`حدك في الذكاء الاصطناعي: ${m.allowance} الشهر ده، استهلكت ${m.used}`, `Your AI limit: ${m.allowance} this month, used ${m.used}`)}</strong></p>
  <progress aria-label="${T("استهلاكي", "My use")}" max="${m.allowance}" value="${Math.min(m.used, m.allowance)}"></progress>`
    : html`<p>${T(`استهلكت ${m.used} الشهر ده، من رصيد الشركة المشترك.`, `You used ${m.used} this month, from the agency's shared pool.`)}</p>`}
  ${Ui.shortcutList([{ href: "/app/usage/log", glyph: "clipboard", title: T("سجلي سطر بسطر", "My log, line by line") }])}
</section>`;
  // One person has nobody to share credits with, so there are no per-person limits to set.
  if (!manager || broker.workspace?.solo) return mineCard;
  const can = lim.canEdit;
  const peopleRows = lim.people.map(
    (p) => html`<tr data-ai-person="${p.id}"><td class="primary">${p.name}</td><td data-label="${T("الحد (فاضي = الافتراضي)", "Limit (blank = default)")}">${can ? html`<input type="number" name="ov_${p.id}" min="0" max="1000000" inputmode="numeric" value="${p.override ?? ""}" placeholder="${lim.defaultCredits ?? ""}" aria-label="${L(lang, "حد " + p.name, "Limit for " + p.name)}">` : p.allowance ?? "—"}</td><td class="num" data-label="${T("استهلك الشهر ده", "Used this month")}">${p.used}${p.allowance != null && lim.mode === "per_user" ? html` <span class="ui-dot ${p.used >= p.allowance ? "bad" : "ok"}">${p.used >= p.allowance ? T("وصل الحد", "At limit") : T("في الحد", "Within")}</span>` : ""}</td></tr>`
  );
  const body = html`${choiceField({
    name: "ai_mode",
    value: lim.mode,
    disabled: !can,
    legend: L(lang, "رصيد الذكاء الاصطناعي بيتوزع إزاي؟", "How is AI credit shared?"),
    options: [
      { value: "pool", label: L(lang, "رصيد مشترك", "Shared pool"), hint: L(lang, "كل الفريق بياخد من رصيد الشركة الشهري.", "Everyone draws from the agency's monthly credits.") },
      { value: "per_user", label: L(lang, "كل شخص له حد", "Each person has a limit"), hint: L(lang, "كل شخص له حد شهري، وده فوق رصيد الشركة. الرصيد المشترك لسه هو السقف.", "Each person has a monthly limit on top of the pool. The pool still caps the agency.") }
    ]
  })}
  <label>${L(lang, "الحد الافتراضي لكل شخص (فاضي = بدون حد)", "Default limit per person (blank = none)")} <input type="number" name="ai_default" min="0" max="1000000" inputmode="numeric" value="${lim.defaultCredits ?? ""}"${can ? "" : html` disabled`}></label>
  ${Ui.table({ head: [T("الشخص", "Person"), T("الحد (فاضي = الافتراضي)", "Limit (blank = default)"), T("استهلك الشهر ده", "Used this month")], body: peopleRows })}`;
  return html`${mineCard}<section class="ui-card stack ui-usage" id="ai-limits" data-ai-limits>
  <div class="ui-card-head"><h2>${T("الذكاء الاصطناعي لكل شخص", "AI use per person")}</h2></div>
  ${query.ai === "saved" ? Kit.notice({ tone: "ok", text: L(lang, "اتحفظ.", "Saved.") }) : ""}
  ${query.ai === "bad" ? Kit.notice({ tone: "bad", text: L(lang, "الرقم لازم يكون عدد صحيح من 0 لـ 1,000,000، أو فاضي.", "A limit must be a whole number from 0 to 1,000,000, or blank.") }) : ""}
  ${can
    ? html`<form method="post" action="/app/usage/ai-limits" class="stack" data-ai-limits-form>${body}${Kit.button({ type: "submit", label: L(lang, "حفظ", "Save") })}</form>`
    : html`<div class="stack" data-ai-limits-readonly>${body}<p class="ui-muted" data-ai-limits-locked>${L(lang, "مالك الشركة لم يسمح للمديرين بتغيير ده.", "The agency owner has not allowed managers to change this")}</p></div>`}
  ${owner
    ? html`<form method="post" action="/app/usage/ai-limits/managers" class="stack" data-ai-managers-form data-instant data-instant-fail="${L(lang, "ما اتحفظش؛ جرّب تاني.", "Not saved; try again.")}">${switchField({ name: "allowed", on: lim.managerCanEdit, lang, label: L(lang, "المديرين يقدروا يغيّروا إعدادات الذكاء الاصطناعي", "Managers can change AI usage settings"), sentence: L(lang, "لما يكون شغّال، المدير يشوف الإعدادات دي ويقدر يغيّرها. لما يتقفل، يشوفها للقراءة بس.", "When on, managers see these settings and can change them. When off, they see them read only.") })}${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "حفظ", "Save") })}</form>`
    : ""}
</section>`;
}

/** The Usage page, which also carries the plan part for managers and the owner. `extra` (notice, created) comes from the plan forms. */
async function renderUsage(pool, page, req, res, extra = {}, status = 200) {
  const lang = langOf(req);
  const { broker } = req.session;
  const manager = isManager(broker);
  const [ai, aiActions] = await Promise.all([Billing.allowance(pool, broker.agency_id), AiCredits.actions(pool)]);
  const lim = await AiLimits.overview(pool, broker);
  const left = Math.max(0, ai.credits.limit - ai.credits.used);
  const planHtml = await require("./plan").sectionsFor(pool, req, extra);
  const overview = html`<section class="ui-card ui-usage" data-ai-credits="${ai.credits.used}" data-ai-credits-limit="${ai.credits.limit}">
  <div class="ui-card-head"><h2>${L(lang, "رصيد الذكاء الاصطناعي (الشهر الحالي)", "AI credits (this month)")}</h2><span class="ui-dot ${left <= 0 ? "bad" : left * 5 <= ai.credits.limit ? "warn" : "ok"}">${left <= 0 ? L(lang, "خلص", "Used up") : left * 5 <= ai.credits.limit ? L(lang, "قرّب يخلص", "Running low") : L(lang, "تمام", "Fine")}</span></div>
  <div class="ui-kpis ui-kpis-wrap">${Ui.kpi({ label: L(lang, "استهلكت", "Used"), value: ai.credits.used })}${Ui.kpi({ label: L(lang, "الحد", "Limit"), value: ai.credits.limit })}${Ui.kpi({ label: L(lang, "باقي", "Left"), value: left })}</div>
  <div class="ui-prog"><span>${L(lang, `باقي ${left}`, `${left} left`)}</span><b dir="ltr">${ai.credits.used} / ${ai.credits.limit}</b><progress aria-label="${L(lang, "رصيد الذكاء الاصطناعي", "AI credits")}" max="${ai.credits.limit}" value="${Math.min(ai.credits.used, ai.credits.limit)}"></progress></div>
  ${Ui.shortcutList([
    { href: "/app/usage/log", glyph: "clipboard", title: L(lang, "سجل الاستخدام سطر بسطر", "Use log, line by line"), data: { "ai-log-link": "" } },
    manager && { href: "#plan", glyph: "chart", title: L(lang, "الباقة والدفع ودعوة شركة", "Plan, payments and invite") }
  ])}
  ${creditTable(aiActions, lang)}
</section>`;
  const panels = [
    [L(lang, "نظرة عامة", "Overview"), overview],
    [manager && !broker.workspace?.solo ? L(lang, "استهلاك الفريق", "Team usage") : L(lang, "استهلاكي", "My usage"),
      html`<div class="stack">${aiLimitSections(lang, broker, lim, req.query)}</div>`]
  ];
  // The plan and how to pay sit above the tabs for managers, so payment is easy to find on the website.
  const open = req.query.ai ? 1 : 0;
  return page(req, res, {
    title: L(lang, "الاستهلاك", "Usage"),
    nav: "settings",
    body: html`${Kit.pageHeading({ title: L(lang, "الاستهلاك", "Usage") })}
${req.query.saved === "1" ? Kit.notice({ tone: "ok", text: L(lang, "اتحفظت.", "Saved.") }) : ""}
${manager ? planHtml : ""}
${panelTabs("usage_sections", panels, { open })}
${manager ? html`<section class="ui-card">${Ui.shortcutList([
    { href: "/app/settings#agency", glyph: "settings", title: L(lang, "إعدادات الشركة", "Agency settings"), description: L(lang, "أسعار العملات وحروف أكواد الوحدات.", "Currency rates and unit code letters."), data: { "agency-settings-link": "" } },
    isAgencyOwner(broker) && { href: "/app/usage/ai", glyph: "spark", title: L(lang, "مفاتيح ميزات الذكاء الاصطناعي", "AI feature switches"), data: { "ai-switches-link": "" } }
  ])}</section>` : ""}`
  }, status);
}

function register(web, { pool, page }) {
  // F24: managers see their agency's AI log; the app owner any agency's (/app/owner links here).
  const logFor = async (req, res, agencyId, base, title, xlsx, { onlyBroker = null } = {}) => {
    const lang = langOf(req);
    const filters = AiLog.filtersOf(req.query);
    if (onlyBroker) filters.brokerId = onlyBroker;
    const log = await AiLog.list(pool, agencyId, filters);
    if (onlyBroker) {
      log.brokers = log.brokers.filter((b) => b.id === onlyBroker);
      log.features = [...new Set(log.rows.map((r) => r.feature))].sort();
    }
    if (xlsx) {
      return res
        .set({ "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="ai-usage-${log.month}.xlsx"` })
        .send(await AiLog.workbook(log, lang));
    }
    return page(req, res, { title, nav: "settings", body: html`${aiLogPage(lang, log, filters, base, title, (await Billing.allowance(pool, agencyId)).credits)}` });
  };
  for (const xlsx of [false, true]) {
    web.get(`/usage/log${xlsx ? ".xlsx" : ""}`, (req, res) => {
      const { broker } = req.session;
      return logFor(req, res, broker.agency_id, "/app/usage/log", L(langOf(req), "سجل استهلاك الذكاء الاصطناعي", "AI usage log"), xlsx, { onlyBroker: isManager(broker) ? null : broker.id });
    });
    web.get(`/owner/agencies/:id/ai-log${xlsx ? ".xlsx" : ""}`, async (req, res) => {
      if (!Dash.isOwner(req.session.broker) || !/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).type("text/plain").send(L(langOf(req), "مش موجود", "Not found"));
      const { rows } = await pool.query("SELECT name FROM agencies WHERE id = $1", [req.params.id]);
      if (!rows[0]) return res.status(404).type("text/plain").send(L(langOf(req), "مش موجود", "Not found"));
      return logFor(req, res, req.params.id, `/app/owner/agencies/${req.params.id}/ai-log`, `${L(langOf(req), "استهلاك الذكاء الاصطناعي", "AI usage")}: ${rows[0].name}`, xlsx);
    });
  }

  web.get("/usage", (req, res) => renderUsage(pool, page, req, res));

  // The agency owner's AI feature switches: one per feature, a master switch per tab.
  web.get("/usage/ai", async (req, res) => {
    const { broker } = req.session;
    if (!isAgencyOwner(broker)) return res.status(403).send(L(langOf(req), "لمالك الشركة بس", "Agency owner only"));
    const lang = langOf(req);
    const sw = await Switches.forAgency(pool, broker.agency_id);
    // The photo sorting switch is not offered while the platform owner has it off.
    const photoSort = await PhotoSort.platformOn(pool);
    return page(req, res, { title: L(lang, "ميزات الذكاء الاصطناعي", "AI features"), nav: "settings", body: html`${Kit.pageHeading({ title: L(lang, "ميزات الذكاء الاصطناعي", "AI features") })}
<p class="muted">${L(lang, "أي ميزة مقفولة بيختفي زرها ومبتصرفش رصيد. مفتاح التبويب بيقفل كل اللي تحته.", "A feature that is off hides its button and spends no credits. A tab's master switch turns off everything under it.")}</p>
${req.query.saved === "1" ? html`<p class="ok">${L(lang, "اتحفظ.", "Saved.")}</p>` : ""}
<form method="post" action="/app/usage/ai" class="stack" data-ai-switches><input type="hidden" name="_csrf" value="${req.session.csrf}">${photoSort ? html`<input type="hidden" name="photo_sort_shown" value="1">` : ""}
${sw.tabs.map((t) => html`<fieldset class="ui-card stack" data-tab="${t.id}"><legend>${L(lang, t.ar, t.en)}</legend>${switchField({ name: `tab_${t.id}`, on: t.on, lang, label: L(lang, "الكل في التبويب ده", "This whole tab") })}
${t.features.filter((f) => f.key !== "photo_sort" || photoSort).map((f) => switchField({ name: `f_${f.key}`, on: f.on, lang, label: L(lang, f.ar, f.en) }))}</fieldset>`)}
${Kit.button({ type: "submit", label: L(lang, "حفظ", "Save") })}</form>
` });
  });

  web.post("/usage/ai", async (req, res) => {
    const { broker } = req.session;
    if (!isAgencyOwner(broker)) return res.status(403).send(L(langOf(req), "لمالك الشركة بس", "Agency owner only"));
    const body = { ...req.body };
    // Not on the page that was posted (platform switch off when it was drawn): keep the owner's saved choice.
    if (!body.photo_sort_shown) body.f_photo_sort = (await Switches.forAgency(pool, broker.agency_id)).settings.ai_switches?.features?.photo_sort === false ? "" : "on";
    await Switches.save(pool, broker, body);
    return res.redirect(303, "/app/usage/ai?saved=1");
  });

  // AI use per person: mode, default limit and per-person limits. The owner, or a manager the owner allowed.
  web.post("/usage/ai-limits", async (req, res) => {
    const { broker } = req.session;
    const overrides = {};
    for (const [k, v] of Object.entries(req.body || {})) if (k.startsWith("ov_") && /^[0-9a-f-]{36}$/i.test(k.slice(3))) overrides[k.slice(3)] = v;
    const r = await AiLimits.save(pool, broker, { mode: req.body.ai_mode, defaultCredits: req.body.ai_default, overrides });
    if (r.error === "forbidden") return res.status(403).type("text/plain").send(L(langOf(req), "مش مسموح", "Not allowed"));
    return res.redirect(303, `/app/usage?ai=${r.ok ? "saved" : "bad"}#ai-limits`);
  });

  // The agency owner lets managers change those settings (or not).
  web.post("/usage/ai-limits/managers", async (req, res) => {
    const r = await AiLimits.setManagerCanEdit(pool, req.session.broker, req.body.allowed === "on");
    if (!r.ok) return res.status(403).type("text/plain").send(L(langOf(req), "لمالك الشركة بس", "Agency owner only"));
    if (req.get("X-Requested-With") === "fetch") return res.sendStatus(204);
    return res.redirect(303, "/app/usage?ai=saved#ai-limits");
  });

  web.post("/usage/fx", async (req, res) => {
    const { broker } = req.session;
    if (!isManager(broker)) return res.status(403).send(L(langOf(req), "للمديرين بس", "Managers only"));
    const out = await Fx.saveRates(pool, broker, {
      USD: req.body.USD, EUR: req.body.EUR, referenceCurrency: req.body.referenceCurrency, referenceRate: req.body.referenceRate
    });
    if (req.body.return === "settings") return res.redirect(303, out.error ? "/app/settings?fx=bad#fx" : "/app/settings?saved=1#fx");
    return res.redirect(303, out.error ? "/app/usage?fx=bad" : "/app/usage?saved=1");
  });

  web.post("/usage/agency", async (req, res) => {
    const { broker } = req.session;
    if (!isManager(broker)) return res.status(403).send(L(langOf(req), "للمديرين بس", "Managers only"));
    // A prefix that isn't 1–4 Latin letters is refused (QA round 4 #95): the current one stays, Settings says the rule and keeps what was typed.
    const prefix = UnitCode.cleanPrefix(req.body.code_prefix);
    if (!prefix) return res.redirect(303, `/app/settings?codebad=1&typed=${encodeURIComponent(String(req.body.code_prefix ?? "").slice(0, 20))}#agency-caps`);
    await pool.query("UPDATE agencies SET code_prefix = $2 WHERE id = $1", [broker.agency_id, prefix]);
    if (req.body.return === "settings") return res.redirect(303, "/app/settings?saved=1#agency-caps");
    return res.redirect(303, "/app/usage?saved=1");
  });
}

module.exports = { register, renderUsage };
