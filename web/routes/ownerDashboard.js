// web/routes/ownerDashboard.js — The app owner's pages (OWNER_BROKER_IDS only; everyone else gets the ordinary 404): /app/owner with
// its tabs Today, Agencies, Money, Problems, Growth, Quality and More, one agency's page, and every form behind them. A tab loads
// only its own data, and a part that fails shows a note in its place. Agency names and numbers only: no client's name or phone.
"use strict";

const Kit = require("../views/kit");
const Pages = require("../views/ownerPages");
const AgencyView = require("../views/ownerAgency");
const Sections = require("../views/ownerSections");
const OwnerBar = require("../views/ownerBar");
const OwnerCharts = require("../views/ownerCharts");
const AnalyticsView = require("../views/analytics");
const { placesSection } = require("../views/placeReview");
const { T, word } = require("../views/ownerText");
const { html, jsonAttr } = require("../html");
const OwnerToday = require("../../services/ownerToday");
const OwnerInsight = require("../../services/ownerInsight");
const OwnerMoney = require("../../services/ownerMoney");
const OwnerProblems = require("../../services/ownerProblems");
const OwnerGrowth = require("../../services/ownerGrowth");
const OwnerQuality = require("../../services/ownerQuality");
const OwnerAgencies = require("../../services/ownerAgencies");
const OwnerOverview = require("../../services/ownerOverview");
const Dash = require("../../services/dashboards");
const Analytics = require("../../services/analytics");
const AccountDeletion = require("../../services/accountDeletion");
const AgencyCreate = require("../../services/agencyCreate");
const AppFixes = require("../../services/appFixes");
const Audit = require("../../services/audit");
const Billing = require("../../services/billing");
const BillingNotices = require("../../services/billingNotices");
const Credits = require("../../services/credits");
const Intake = require("../../services/leadIntake");
const Onboarding = require("../../services/onboarding");
const PhotoSort = require("../../services/photoSort");
const PlaceReview = require("../../services/placeReview");
const PriceReading = require("../../services/priceReading");
const Referrals = require("../../services/referrals");
const Signup = require("../../services/signup");
const ErrorReports = require("../../lib/errorReports");
const Switches = require("../../services/platformSwitches");
const Support = require("../../services/ownerSupport");
const SupportDesk = require("../../services/support");
const OwnerSupportDeskView = require("../views/ownerSupportDesk");
const Backups = require("../../services/backupStatus");
const StorePricing = require("../../services/storePricing");
const WaIntake = require("../../services/waIntake");
const WaUsage = require("../../services/waUsage");
const Phone = require("../../domain/phone");
const Plans = require("../../domain/plans");
const Reading = require("../../domain/priceReading");
const Period = require("../../lib/period");
const Swallow = require("../../lib/swallow");
const { getConfig } = require("../../config");
const { L } = require("../../lib/copy");
const { of: errorText } = require("../../lib/errorText");

const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const notFound = (req, res, page) =>
  page(req, res, { title: L(langOf(req), "غير موجود", "Not found"), body: Kit.errorPage({ code: 404, title: L(langOf(req), "الصفحة غير موجودة", "Page not found"), text: "", action: Kit.button({ href: "/app/", label: L(langOf(req), "الرئيسية", "Home"), variant: "quiet", size: "sm" }) }) }, 404);

const UUID = /^[0-9a-f-]{36}$/i;
const PAGE = 25;
/** One slice of a long list and its pager. The lists are capped upstream, so the pages are cut in memory. */
function slice(req, key, rows, hash, lang) {
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const at = Math.min(Period.pageOf(req.query[`${key}_page`], PAGE).page, pages);
  const params = Object.fromEntries(Object.entries(req.query).filter(([k, v]) => typeof v === "string" && k !== "saved"));
  const link = (n) => `/app/owner${Period.qs(params, { [`${key}_page`]: n > 1 ? n : "" })}#${hash}`;
  return { rows: rows.slice((at - 1) * PAGE, at * PAGE), total: rows.length, foot: Kit.pager({ page: at, pages, link, lang, data: { pager: key } }) };
}

const TABS = new Set(OwnerBar.TABS.map(([key]) => key));
const more = (section) => `/app/owner?tab=more&section=${section}`;
// The tabs of the page before this one, so old links and saved messages still open the right place.
const OLD_TABS = { overview: "/app/owner", health: "/app/owner?tab=quality", market: more("leads"), admin: "/app/owner?tab=more", errors: "/app/owner?tab=problems&kind=error", reports: "/app/owner?tab=problems&kind=report" };
// Parts that moved: the server never sees a link's #part, so the page carries this list and web/static/app.js follows it.
const MOVED = {
  ...Object.fromEntries(Object.entries({
    signups: ["signups", "trial-agencies", "grace-agencies", "demos", "trials", "trial-tiles"], new: ["new-agency"], stuck: ["stuck"], referrals: ["referrals"], announce: ["announce", "owner-log"],
    settings: ["whatsapp-auth", "whatsapp-forwarding", "app-fixes", "targets"], plans: ["credit-plans", "store-pricing", "credit-bundles", "credit-actions", "grace-ai", "price-reading"], leads: ["lead-intake"],
    market: ["an-status", "an-switches", "an-funnel"], places: ["places"]
  }).flatMap(([section, ids]) => ids.map((id) => [id, more(section)]))),
  payments: "/app/owner?tab=money", "credit-requests": "/app/owner?tab=money", "ai-agencies": "/app/owner?tab=money", agencies: "/app/owner?tab=agencies", "error-log": "/app/owner?tab=problems",
  delivery: "/app/owner?tab=quality", "owner-search": "/app/owner/searches"
};
const PROBLEM_BACK = /^\/app\/owner(\?tab=problems(&kind=(error|report|slow))?(&state=closed)?|\/agencies\/[0-9a-f-]{36})$/i;

/** The page around a tab: the bar, a heading, what just happened, the tab's parts. */
const frame = (lang, { tab, title, back = null, notice = null, body }) => html`<div data-hash-places="${jsonAttr(MOVED)}">${OwnerBar.ownerBar(lang, tab)}${Kit.pageHeading({ title, back })}
${notice || ""}
<div class="stack">${body}</div></div>`;

const SAVED = { 1: "saved", fixed: "fixedDone", ignored: "ignoredDone", open: "reopenedDone" };
const savedNotice = (req, lang) => (req.method === "GET" && Object.hasOwn(SAVED, String(req.query.saved)) ? Kit.notice({ tone: "ok", text: T(lang, SAVED[req.query.saved]) }) : null);

/** A promise that several parts wait for; its failure is told by the parts that need it. */
const shared = (promise) => { promise.catch(() => {}); return promise; };

/** The place a form's answer shows: the part of the page its form is in. */
function placeOfForm(path) {
  if (/\/(payments|credit-requests)\//.test(path)) return { tab: "money" };
  if (/\/problems$/.test(path)) return { tab: "problems" };
  const section = /\/(places|areas)\//.test(path) ? "places" : /\/announce$/.test(path) ? "announce" : /\/(signup|signup\/whatsapp|pay-to|targets|whatsapp-forwarding|app-fixes|photo-sort)$/.test(path) ? "settings"
    : /\/(credit-\w+|grace-ai|store-pricing|price-reading\/.*)$/.test(path) ? "plans" : /\/agencies$/.test(path) ? "new" : /\/referrals(\/|$)/.test(path) ? "referrals" : /\/deletions\//.test(path) ? "deletions" : /\/intake(\/|$)/.test(path) ? "leads" : "signups";
  return { tab: "more", section };
}

function register(web, { pool, page }) {
  /** part(name, build): the markup, or a note in its place when it fails, so one broken number never takes the page down. */
  const parts = (req, lang) => (name, build) => build().catch((err) => {
    Swallow.logged(pool, `owner.${name}`)(err);
    return Kit.notice({ tone: "bad", text: L(lang, "الجزء ده ما اتحمّلش. باقي الصفحة شغال.", "This part did not load. The rest of the page works."), action: Kit.button({ href: req.method === "GET" ? req.originalUrl : "/app/owner", label: L(lang, "جرّب تاني", "Try again"), variant: "quiet", size: "sm" }), data: { "part-failed": name } });
  });

  // Each More section: the parts it draws.
  const SECTIONS = {
    signups: ({ part, lang }) => [
      part("signups", async () => {
        const [signups, trials, lapsed] = await Promise.all([Signup.pending(pool), Billing.trialAgencies(pool), Billing.lapsedAgencies(pool)]);
        return Sections.signupSections({ signups, trials, lapsed }, lang);
      }),
      part("demos", async () => {
        const { demos, trials } = await Dash.demoRequests(pool);
        return html`${Sections.demosSection(demos, lang)}${trials.length ? Sections.legacyTrialsSection(trials, lang) : ""}`;
      })
    ],
    new: ({ lang }) => [Sections.newAgencySection(lang)],
    stuck: ({ part, lang, req }) => [part("stuck", async () => Sections.stuckSection(slice(req, "stuck", await Onboarding.stuckList(pool), "stuck", lang), lang))],
    deletions: ({ part, lang }) => [part("deletions", async () => Sections.deletionsSection(await AccountDeletion.openRequests(pool), lang))],
    referrals: ({ part, lang }) => [part("referrals", async () => Sections.referralsSection(await Referrals.overview(pool), lang))],
    announce: ({ part, lang, req }) => [part("announce", async () => Sections.announceSection(slice(req, "log", await OwnerAgencies.auditLog(pool), "owner-log", lang), lang))],
    settings: ({ part, lang, targets }) => [
      part("service", async () => Sections.serviceSection(await Switches.state(pool), await Backups.lastBackup(), lang)),
      part("signup", async () => Sections.signupSettingsSection(await Signup.trialSettings(pool), lang)),
      part("payment-settings", async () => { const [channels, notifyChannels, payTo] = await Promise.all([Billing.paymentChannels(pool), Billing.billingNotifyChannels(pool), Billing.payTo(pool)]); return Sections.paymentSettingsSection({ channels, notifyChannels, payTo }, lang); }),
      part("targets", async () => Pages.targetsCard(await OwnerToday.targets(pool), lang, targets)),
      part("whatsapp", async () => Sections.whatsappAuthSection({ ...(await WaUsage.usage(pool)), enabled: await WaUsage.switchOn(pool), allowOverCap: await WaUsage.allowOverCap(pool) }, lang)),
      part("forwarding", async () => Sections.forwardingSection({ ...(await WaIntake.switchState(pool)), enabled: getConfig().whatsapp.enabled, number: process.env.WHATSAPP_BUSINESS_PHONE || "" }, lang)),
      part("app-fixes", async () => Sections.appFixesSection(await AppFixes.switchState(pool), lang)),
      part("photo-sort", async () => Sections.photoSortSection(await PhotoSort.platformOn(pool), lang))
    ],
    plans: ({ part, lang }) => [
      part("credits", async () => Sections.creditsSection(await Credits.ownerOverview(pool), lang)),
      part("store-pricing", async () => Sections.storePricingSection(await StorePricing.soloStorePrices(pool), lang)),
      part("price-reading", async () => Sections.readingSection(await PriceReading.overview(pool), lang))
    ],
    leads: ({ part, lang }) => [part("leads", async () => { const t = await Intake.tracking(pool); return html`${Sections.intakeBanner(t.rows, lang)}${Sections.intakeSection(t, lang, { baseUrl: require("../../lib/links").siteOrigin() })}`; })],
    market: ({ part, lang, req }) => [part("market", async () => {
      const picked = String(req.query.an_agency || "");
      return AnalyticsView.ownerTab(await Analytics.forOwner(pool, req.session.broker, { agencyId: UUID.test(picked) ? picked : null }), await Analytics.status(pool), lang, req.session.csrf);
    })],
    places: ({ part, lang, req }) => [part("places", async () => placesSection(await PlaceReview.queue(pool), lang, req.session.csrf))]
  };

  const VIEWS = {
    today: ({ part, lang }) => {
      const snap = shared(OwnerToday.snapshot(pool));
      return [
        part("needs", async () => Pages.needsCard(await OwnerToday.needs(pool, (await snap).rows), lang)),
        part("support-widget", async () => OwnerSupportDeskView.homeWidget(await SupportDesk.summary(pool), lang)),
        part("numbers", async () => Pages.kpiTiles((await snap).kpis, lang)),
        part("burn", async () => Pages.burnForecastCard((await Credits.usageByAgency(pool)).filter((a) => a.willRunOut), lang)),
        part("trend", async () => Pages.trendCard(await OwnerMoney.trend(pool, (await snap).kept), lang))
      ];
    },
    agencies: ({ part, lang, req }) => [part("agencies", async () => {
      const filter = Object.hasOwn(OwnerInsight.FILTERS, String(req.query.filter)) ? String(req.query.filter) : "all";
      const q = String(req.query.q || "").trim().slice(0, 80);
      const data = await OwnerInsight.rows(pool);
      const { items, counts } = await OwnerInsight.list(pool, { filter, q, data });
      const cut = slice(req, "ag", items, "agencies", lang);
      return Pages.agencies({ items: cut.rows, counts, total: items.length, pager: cut.foot, founding: await OwnerAgencies.foundingCount(pool), mix: OwnerCharts.planMix(data.filter((r) => r.approval === "approved").map((r) => r.record), lang) }, { filter, q }, lang);
    })],
    money: ({ part, lang, receivedById = {} }) => {
      const data = shared(OwnerMoney.load(pool));
      return [
        OwnerBar.subRow(lang, "money", "now"),
        part("payments", async () => Pages.pendingCard((await data).pending, lang, { receivedById })),
        part("credit-requests", async () => { const list = await Credits.pendingRequests(pool); return list.length ? Sections.creditRequestsSection(list, lang) : ""; }),
        part("money", async () => Pages.money(await data, lang)),
        part("renewals", async () => Pages.renewalsCard(await Billing.renewalsDue(pool), lang)),
        part("expired", async () => Pages.expiredCard(await Billing.expiredPayments(pool), lang))
      ];
    },
    problems: ({ part, lang, req }) => [part("problems", async () => {
      const kind = ["error", "report", "slow"].includes(req.query.kind) ? req.query.kind : "";
      const state = req.query.state === "closed" ? "closed" : "open";
      return Pages.problems(await OwnerProblems.list(pool, { state, kind: kind || null }), { kind, state }, lang);
    })],
    support: ({ part, lang, req }) => [part("support-desk", async () => {
      const status = ["open", "waiting_user", "snoozed", "resolved", "all"].includes(req.query.status) ? req.query.status : "open";
      const label = String(req.query.label || "").trim().slice(0, 32);
      const q = String(req.query.q || "").trim().slice(0, 80);
      const overdue = req.query.overdue === "1";
      const period = ["weekly", "monthly", "yearly"].includes(req.query.period) ? req.query.period : "weekly";
      const ticketId = /^\d{1,12}$/.test(String(req.query.ticket || "")) ? req.query.ticket : null;
      const [list, sum, tr, selected] = await Promise.all([
        SupportDesk.listForOwner(pool, { status, label, q, overdueOnly: overdue }),
        SupportDesk.summary(pool),
        SupportDesk.trends(pool, period),
        ticketId ? SupportDesk.getForOwner(pool, ticketId) : Promise.resolve(null)
      ]);
      const notice = req.query.saved === "reply" ? Kit.notice({ tone: "ok", text: L(lang, "تم إرسال الرد.", "Reply sent.") }) : null;
      return OwnerSupportDeskView.deskView({ list, selected, summary: sum, trends: tr, query: { status, label, q, overdue, period }, lang, csrf: req.session.csrf, notice });
    })],
    growth: ({ part, lang }) => [OwnerBar.growthRow(lang, "growth"), part("growth", async () => Pages.growth(await OwnerGrowth.load(pool), lang))],
    quality: ({ part, lang }) => [
      OwnerBar.growthRow(lang, "quality"),
      OwnerBar.subRow(lang, "quality", "now"),
      part("quality", async () => Pages.quality(await OwnerQuality.load(pool), lang)),
      part("jobs", async () => {
        const { rows } = await pool.query("SELECT name, last_status, last_finished_at FROM crm_jobs ORDER BY name");
        return Sections.jobsSection(rows, OwnerOverview.overdueJobs(rows, new Date(), OwnerOverview.everyMsByName()).jobs, lang);
      }),
      part("delivery", async () => Sections.deliverySection(await Dash.deliveryHealth(pool), lang))
    ],
    more: (ctx) => (ctx.section ? SECTIONS[ctx.section](ctx) : [Pages.moreList(ctx.lang)])
  };

  /** A tab of the owner page, or the More section a form is in. `place` = { tab, section, targets, receivedById } (default: from the form's path). */
  const ownerView = async (req, res, notice = null, status = 200, place = {}) => {
    const lang = langOf(req);
    const { tab, section = "", targets, receivedById = {} } = { ...(place.section && !place.tab ? { tab: "more" } : placeOfForm(req.path)), ...place };
    const body = await Promise.all(VIEWS[tab]({ req, lang, section, targets, receivedById, part: parts(req, lang) }));
    const title = section ? Pages.moreTitle(section, lang) : OwnerBar.tabTitle(lang, tab);
    // A section page sits under the tab that lists it.
    const home = section ? Pages.tabOf(section) : tab;
    const back = section ? { href: `/app/owner?tab=${home}`, label: OwnerBar.tabTitle(lang, home) } : null;
    if (!section && ["agencies", "money", "problems", "growth"].includes(tab)) body.unshift(Pages.tabTools(lang, tab));
    return page(req, res, { title, nav: "owner", body: frame(lang, { tab: home, title, back, notice: notice || savedNotice(req, lang), body }) }, status);
  };
  const ownerOnly = (handler) => async (req, res) => {
    if (!Dash.isOwner(req.session.broker)) return notFound(req, res, page);
    return handler(req, res, langOf(req));
  };
  const idParam = (req) => (/^\d{1,12}$/.test(req.params.id) ? Number(req.params.id) : null);
  const uuidParam = (req) => (UUID.test(req.params.id) ? req.params.id : null);

  web.get("/owner", ownerOnly((req, res) => {
    const tab = String(req.query.tab || "today");
    const section = String(req.query.section || "");
    if (UUID.test(String(req.query.an_agency || "")) && section !== "market") return res.redirect(302, `${more("market")}&an_agency=${req.query.an_agency}`);
    if (Object.hasOwn(OLD_TABS, tab)) return res.redirect(302, OLD_TABS[tab]);
    return ownerView(req, res, null, 200, { tab: TABS.has(tab) ? tab : "today", section: tab === "more" && Object.hasOwn(SECTIONS, section) ? section : "" });
  }));

  const ok = (text) => Kit.notice({ tone: "ok", text: text });
  const bad = (text) => Kit.notice({ tone: "bad", text: text });
  web.post("/owner/signup/whatsapp", ownerOnly(async (req, res, lang) => {
    const { id, agency_id } = req.session.broker;
    const enabled = req.body.enabled === "1";
    const allowOverCap = req.body.allow_over_cap === "1";
    await Audit.recordStrict(pool, { agencyId: agency_id, brokerId: id, action: "whatsapp_auth_switch", payload: { enabled, allowOverCap } });
    await WaUsage.setSwitch(pool, enabled, id, { allowOverCap });
    return ownerView(req, res, ok(enabled ? L(lang, "إعدادات الدخول والتسجيل بواتساب اتحفظت.", "WhatsApp sign-in and sign-up settings saved.") : L(lang, "الدخول والتسجيل بواتساب اتقفلوا.", "WhatsApp sign-in and sign-up are off.")));
  }));

  web.post("/owner/store-pricing", ownerOnly(async (req, res, lang) => {
    const { id, agency_id } = req.session.broker;
    const r = await StorePricing.save(pool, req.body, id);
    if (r.error) return ownerView(req, res, bad(L(lang, "راجع النسب وأسعار التعديل اليدوي (أرقام صحيحة موجبة).", "Check the percentages and manual overrides (positive whole numbers).")), 422);
    await Audit.recordStrict(pool, { agencyId: agency_id, brokerId: id, action: "store_pricing_save", payload: r.cfg });
    return ownerView(req, res, ok(L(lang, "إعدادات تسعير المتاجر اتحفظت.", "Store pricing settings saved.")));
  }));

  web.post("/owner/photo-sort", ownerOnly(async (req, res, lang) => {
    const { id, agency_id } = req.session.broker;
    const enabled = req.body.enabled === "1";
    await Audit.recordStrict(pool, { agencyId: agency_id, brokerId: id, action: "photo_sort_switch", payload: { enabled } });
    await PhotoSort.setPlatform(pool, enabled, id);
    return ownerView(req, res, ok(enabled ? L(lang, "ترتيب الصور بالذكاء الاصطناعي اتفتح.", "AI photo sorting is on.") : L(lang, "ترتيب الصور بالذكاء الاصطناعي اتقفل.", "AI photo sorting is off.")));
  }));

  // Saves a three-way switch and says what it means now.
  const pilotRoute = (path, save, action, said) => web.post(path, ownerOnly(async (req, res, lang) => {
    const { id, agency_id } = req.session.broker;
    const r = await save(pool, { mode: req.body.mode, phones: req.body.phones }, id);
    if (r.error) return ownerView(req, res, bad(r.error === "phones_missing" ? L(lang, "اكتب رقم واحد على الأقل، أو اختار «مقفول».", "Type at least one phone, or choose Off.") : L(lang, "في رقم مش مظبوط. اكتب رقم في كل سطر.", "One of the phones is not valid. Type one per line.")), 422);
    await Audit.record(pool, { agencyId: agency_id, brokerId: id, action, payload: { mode: r.mode, phones: r.phones.length } });
    const missing = r.mode === "list" && r.unknown.length ? ` ${L(lang, `مش بروكر نشط عندنا: ${r.unknown.map((p) => `+${p}`).join("، ")}`, `Not an active broker here: ${r.unknown.map((p) => `+${p}`).join(", ")}`)}` : "";
    return ownerView(req, res, ok(`${said(r, lang)[r.mode]}${missing}`));
  }));
  pilotRoute("/owner/whatsapp-forwarding", WaIntake.setSwitch, "whatsapp_intake_switch", (r, lang) => ({
    off: L(lang, "رقم الاستقبال اتقفل.", "The forwarding number is off."),
    list: L(lang, `الرقم مفتوح لـ ${r.phones.length} رقم بس.`, `The number is open for ${r.phones.length} phone(s) only.`),
    all: L(lang, "الرقم مفتوح لكل البروكرز النشطين.", "The number is open for all active brokers.")
  }));
  pilotRoute("/owner/app-fixes", AppFixes.setSwitch, "app_fixes_switch", (r, lang) => ({
    off: L(lang, "الإصلاحات السريعة اتقفلت.", "Quick app fixes are off."),
    list: L(lang, `الإصلاحات السريعة مفتوحة لـ ${r.phones.length} رقم بس.`, `Quick app fixes are open for ${r.phones.length} phone(s) only.`),
    all: L(lang, "الإصلاحات السريعة مفتوحة لكل مستخدمي التطبيق.", "Quick app fixes are open for everyone who uses the app.")
  }));

  // One agency's page and its controls (test mark, source, plan, suspend), and an announcement to every manager.
  const agencyView = async (req, res, lang, notice = null, status = 200) => {
    const id = uuidParam(req);
    const a = id ? await OwnerAgencies.get(pool, id) : null;
    if (!a) return notFound(req, res, page);
    const part = parts(req, lang);
    const insight = shared(OwnerInsight.insight(pool, id));
    const people = insight.then((x) => x.people, () => null);
    const body = html`${await part("agency", async () => AgencyView.insightSections(await insight, lang))}
${AgencyView.teamCard(a.team, await people, lang, a.id)}
${AgencyView.controls(a, lang, await OwnerAgencies.foundingCount(pool))}`;
    return page(req, res, { title: a.name, nav: "owner", body: frame(lang, { tab: "agencies", title: a.name, notice: notice || savedNotice(req, lang), body }) }, status);
  };
  web.get("/owner/agencies/:id", ownerOnly((req, res, lang) => agencyView(req, res, lang)));
  web.post("/owner/agencies/:id/test", ownerOnly(async (req, res) => {
    const id = uuidParam(req);
    const r = id ? await OwnerAgencies.setTest(pool, req.session.broker, id, req.body.on === "1") : { error: "not_found" };
    return r.error ? notFound(req, res, page) : res.redirect(303, `/app/owner/agencies/${id}?saved=1#control`);
  }));
  web.post("/owner/agencies/:id/source", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await OwnerAgencies.setSource(pool, req.session.broker, id, req.body.source || null) : { error: "not_found" };
    if (r.error === "not_found") return notFound(req, res, page);
    if (r.error) return agencyView(req, res, lang, bad(L(lang, "اختار مصدر من القايمة.", "Pick a source from the list.")), 422);
    return res.redirect(303, `/app/owner/agencies/${id}?saved=1#control`);
  }));
  web.post("/owner/problems", ownerOnly(async (req, res, lang) => {
    const { key, state } = req.body;
    const r = await OwnerProblems.setState(pool, req.session.broker, { key, state, reply: req.body.reply });
    if (r.error) return ownerView(req, res, bad(r.error === "not_found" ? L(lang, "المشكلة دي مش موجودة.", "That problem is not there any more.") : L(lang, "اختار حالة صحيحة.", "Pick a valid status.")), r.error === "not_found" ? 404 : 422);
    const back = PROBLEM_BACK.test(req.body.back) ? req.body.back : "/app/owner?tab=problems";
    return res.redirect(303, `${back}${back.includes("?") ? "&" : "?"}saved=${state}`);
  }));
  web.post("/owner/targets", ownerOnly(async (req, res, lang) => {
    const typed = Object.fromEntries(Object.keys(OwnerToday.KPIS).filter((id) => typeof req.body[id] === "string").map((id) => [id, req.body[id].trim()]));
    const r = await OwnerToday.saveTargets(pool, req.session.broker, Object.fromEntries(Object.entries(typed).map(([id, text]) => [id, text === "" ? null : Number(text)])));
    if (r.error) return ownerView(req, res, bad(T(lang, "targetBad", { l: Object.hasOwn(OwnerToday.KPIS, r.field) ? word(lang, "kpi", r.field) : T(lang, "targets") })), 422, { targets: { typed, field: r.field } });
    return res.redirect(303, "/app/owner?tab=more&section=settings&saved=1#targets");
  }));
  web.post("/owner/agencies/:id/plan", ownerOnly(async (req, res, lang) => {
    if (!uuidParam(req)) return notFound(req, res, page);
    const r = await OwnerAgencies.setPlan(pool, req.session.broker, req.params.id, { plan: req.body.plan, until: req.body.until || null, months: req.body.months ?? null, pilot: req.body.pilot === "1", shorten: req.body.shorten === "1" });
    if (r.error === "not_found") return notFound(req, res, page);
    if (r.error === "shortens_paid_time") return agencyView(req, res, lang, bad(L(lang, "ده هيقصّر مدة الشركة دفعتها. لو متأكد، فعّل «قصّر المدة» واحفظ تاني.", "This would cut time the agency already has. If you mean it, turn on \"Shorten the time\" and save again.")), 422);
    if (r.error) return agencyView(req, res, lang, bad(L(lang, "راجع الباقة، واكتب تاريخ النهاية أو عدد الشهور.", "Check the plan, and give an end date or a number of months.")), 422);
    return agencyView(req, res, lang, ok(L(lang, "الباقة اتحفظت.", "Plan saved.")));
  }));
  web.post("/owner/agencies/:id/extend", ownerOnly(async (req, res, lang) => {
    if (!uuidParam(req)) return notFound(req, res, page);
    const r = await OwnerAgencies.extend(pool, req.session.broker, req.params.id, { months: req.body.months, amount: req.body.amount, gift: req.body.gift === "1" });
    if (r.error === "not_found") return notFound(req, res, page);
    if (r.error) {
      const msg = r.error === "invalid"
        ? r.field === "months" ? L(lang, "اكتب عدد الشهور: من 1 لـ 36.", "Enter the months: 1 to 36.") : L(lang, "اكتب المبلغ اللي وصلك، أو فعّل «هدية» وسيب المبلغ فاضي.", "Enter the amount you received, or turn on Gift and leave the amount empty.")
        : r.error === "pilot" ? L(lang, "الشركة تجريبية (Pilot) ببلاش ومالهاش تاريخ نهاية. اختار لها باقة الأول.", "A pilot agency is free and has no end date. Give it a plan first.") : errorText(r.error, lang);
      return agencyView(req, res, lang, bad(msg), r.error === "forbidden" ? 403 : 422);
    }
    const until = new Date(r.agency.paid_until).toISOString().slice(0, 10);
    return res.redirect(303, `/app/owner/agencies/${req.params.id}?saved=1&extended=${encodeURIComponent(until)}#control`);
  }));
  web.post("/owner/deletions/:id/done", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await AccountDeletion.markHandled(pool, req.session.broker, id) : { error: "not_found" };
    return r.error ? ownerView(req, res, bad(L(lang, "الطلب مش موجود أو اتقفل قبل كده.", "That request is not there, or was closed before.")), 404) : ownerView(req, res, ok(L(lang, "الطلب اتقفل.", "The request is closed.")));
  }));
  web.post("/owner/agencies/:id/price-lock", ownerOnly(async (req, res, lang) => {
    if (!uuidParam(req)) return notFound(req, res, page);
    const r = await OwnerAgencies.setPriceLock(pool, req.session.broker, req.params.id, req.body.lock === "1");
    if (r.error === "not_found") return notFound(req, res, page);
    if (r.error) return agencyView(req, res, lang, bad(errorText(r.error, lang)), 403);
    return agencyView(req, res, lang, ok(r.until ? L(lang, "السعر اتثبّت ١٢ شهر.", "The price is locked for 12 months.") : L(lang, "تثبيت السعر اتشال.", "The price lock is off.")));
  }));
  web.post("/owner/agencies/:id/founding", ownerOnly(async (req, res, lang) => {
    if (!uuidParam(req)) return notFound(req, res, page);
    const r = await OwnerAgencies.setFounding(pool, req.session.broker, req.params.id, req.body.founding === "1");
    if (r.error === "not_found") return notFound(req, res, page);
    if (r.error === "full") return agencyView(req, res, lang, bad(L(lang, `وصلت لـ ${r.max} شريك مؤسس. مفيش أماكن تانية.`, `All ${r.max} Founding Partner places are taken.`)), 409);
    return agencyView(req, res, lang, ok(r.founding ? L(lang, "الشركة بقت شريك مؤسس.", "The agency is now a Founding Partner.") : L(lang, "اتشالت من الشركاء المؤسسين.", "Removed from the Founding Partners.")));
  }));
  web.post("/owner/agencies/:id/analytics", ownerOnly(async (req, res, lang) => {
    if (!uuidParam(req)) return notFound(req, res, page);
    const r = await Analytics.setEnabled(pool, req.session.broker, req.params.id, req.body.on === "1");
    if (r.error) return notFound(req, res, page);
    const note = ok(r.enabled ? L(lang, "تحليلات السوق اتفتحت للشركة.", "Market analytics is on for the agency.") : L(lang, "تحليلات السوق اتقفلت للشركة.", "Market analytics is off for the agency."));
    return req.body.from === "tab" ? ownerView(req, res, note, 200, { section: "market" }) : agencyView(req, res, lang, note);
  }));
  web.get("/owner/analytics/:table", ownerOnly(async (req, res) => {
    const name = String(req.params.table).replace(/\.csv$/, "");
    const r = await Analytics.exportCsv(pool, req.session.broker, name);
    if (r.error) return notFound(req, res, page);
    return res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="analytics_${name}_${new Date().toISOString().slice(0, 10)}.csv"` }).send("﻿" + r.csv);
  }));
  web.post("/owner/agencies/:id/extra-seats", ownerOnly(async (req, res, lang) => {
    if (!uuidParam(req)) return notFound(req, res, page);
    const r = await OwnerAgencies.addExtraSeats(pool, req.session.broker, req.params.id, req.body.seats);
    if (r.error === "not_found") return notFound(req, res, page);
    if (r.error) {
      const msg = { invalid: L(lang, `اكتب من 1 لـ ${Plans.EXTRA_SEAT.max} مستخدم.`, `Enter 1 to ${Plans.EXTRA_SEAT.max} seats.`), pilot: L(lang, "الشركة تجريبية (Pilot): مفيش مستخدمين إضافيين.", "A pilot agency can't have extra seats."), lapsed: L(lang, "الباقة خلصت (سماح / قراءة فقط / متوقفة): لازم تتجدد الأول.", "The plan has ended (grace / read-only / stopped): it must be renewed first."), not_paid: L(lang, "الشركة مش على باقة مدفوعة شغالة.", "The agency is not on a running paid plan."), limit: L(lang, `الحد الأقصى ${Plans.EXTRA_SEAT.max} مستخدمين إضافيين.`, `At most ${Plans.EXTRA_SEAT.max} extra seats in all.`), renewal_pending: errorText("renewal_pending", lang), forbidden: L(lang, "مش مسموح.", "Not allowed.") }[r.error] || r.error;
      return agencyView(req, res, lang, bad(msg), r.error === "forbidden" ? 403 : 422);
    }
    return agencyView(req, res, lang, ok(L(lang, `اتضاف ${r.payment.seats} مستخدم. الدفعة ${r.payment.reference}: ${r.payment.amount_egp} ج.م.`, `Added ${r.payment.seats} seat(s). Payment ${r.payment.reference}: ${r.payment.amount_egp} EGP.`)));
  }));
  web.post("/owner/agencies/:id/suspend", ownerOnly(async (req, res, lang) => {
    if (!uuidParam(req)) return notFound(req, res, page);
    const r = await OwnerAgencies.suspend(pool, req.session.broker, req.params.id);
    if (r.error === "not_found") return notFound(req, res, page);
    return agencyView(req, res, lang, r.ok ? ok(L(lang, `اتوقفت (${r.brokers} بروكر).`, `Suspended (${r.brokers} brokers).`)) : bad(r.error === "own_agency" ? errorText(r.error, lang) : L(lang, "موقوفة بالفعل.", "Already suspended.")), r.error === "own_agency" ? 422 : 200);
  }));
  web.post("/owner/agencies/:id/resume", ownerOnly(async (req, res, lang) => {
    if (!uuidParam(req)) return notFound(req, res, page);
    const r = await OwnerAgencies.resume(pool, req.session.broker, req.params.id);
    if (r.error === "not_found") return notFound(req, res, page);
    return agencyView(req, res, lang, r.ok ? ok(L(lang, `رجعت (${r.brokers} بروكر).`, `Resumed (${r.brokers} brokers).`)) : bad(L(lang, "مش موقوفة.", "Not suspended.")));
  }));
  web.get("/owner/renewals.csv", ownerOnly(async (req, res) => {
    // A cell starting with =, +, - or @ is read as a formula by spreadsheets.
    const cell = (v) => `"${String(v ?? "").replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
    const rows = (await Billing.renewalsDue(pool)).map((r) => [r.name, r.plan, r.months, new Date(r.until).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" }), r.egp].map(cell).join(","));
    res.set({ "Content-Disposition": 'attachment; filename="renewals.csv"', "Cache-Control": "private, no-store" }).type("text/csv; charset=utf-8");
    return res.send(`\ufeffagency,plan,months,ends,egp\n${rows.join("\n")}\n`);
  }));

  web.post("/owner/announce", ownerOnly(async (req, res, lang) => {
    const r = await OwnerAgencies.announce(pool, req.session.broker, { title: req.body.title, body: req.body.body });
    return ownerView(req, res, r.ok ? ok(L(lang, `الإعلان اتبعت لـ ${r.sent} مدير.`, `Sent to ${r.sent} managers.`) + (r.failed ? L(lang, ` ${r.failed} ما وصلتلهمش.`, ` ${r.failed} did not get it.`) : "")) : bad(L(lang, "اكتب عنوان.", "Type a title.")), r.ok ? 200 : 422);
  }));

  web.post("/owner/agencies/:id/message", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await OwnerAgencies.announce(pool, req.session.broker, { title: req.body.title, body: req.body.body, agencyId: id }) : { error: "not_found" };
    if (r.error === "not_found") return notFound(req, res, page);
    return agencyView(req, res, lang, r.ok ? ok(L(lang, `الرسالة اتبعتت لـ ${r.sent} مدير.`, `Sent to ${r.sent} managers.`)) : bad(L(lang, "اكتب عنوان.", "Write a title.")), r.ok ? 200 : 422);
  }));

  web.post("/owner/service", ownerOnly(async (req, res, lang) => {
    const { id, agency_id } = req.session.broker;
    const input = { maintenance: req.body.maintenance === "1", message: req.body.message, minAppVersion: req.body.minAppVersion };
    await Audit.recordStrict(pool, { agencyId: agency_id, brokerId: id, action: "platform_switches", payload: input });
    const r = await Switches.save(pool, input);
    return ownerView(req, res, r.error ? bad(L(lang, "النسخة لازم تكون زي 1.2.0.", "The version must look like 1.2.0.")) : ok(L(lang, "اتحفظ.", "Saved.")), r.error ? 422 : 200, { tab: "more", section: "settings" });
  }));

  web.post("/owner/signup", ownerOnly(async (req, res, lang) => {
    if (req.body.trial_settings === "1") {
      const saved = await Signup.saveTrialSettings(pool, req.body);
      return ownerView(req, res, saved
        ? ok(L(lang, "إعدادات التجارب اتحفظت.", "Trial settings saved."))
        : bad(L(lang, "راجع عدد الأيام والرصيد.", "Enter valid whole numbers for trial days and credits.")), saved ? 200 : 422);
    }
    await Signup.setOpen(pool, req.body.open === "1");
    return ownerView(req, res, ok(req.body.open === "1" ? L(lang, "التجربة المجانية اتفتحت.", "Free trial sign-up is open.") : L(lang, "التسجيل اتقفل.", "Free trial sign-up is closed.")));
  }));

  // CRM owner only: create an agency and its owner; the owner's Telegram start link is shown once.
  web.post("/owner/agencies", ownerOnly(async (req, res, lang) => {
    const r = await AgencyCreate.createAgency(pool, req.session.broker, { agency: req.body.agency, logo: req.body.logo, ownerName: req.body.ownerName, ownerPhone: req.body.ownerPhone, plan: req.body.plan });
    if (r.error) {
      const msg = { agency: L(lang, "اكتب اسم الشركة.", "Enter the agency name."), logo: L(lang, "اللوجو لازم يكون لينك https.", "The logo must be an https link."), name: L(lang, "اكتب اسم المالك.", "Enter the owner's name."), phone: L(lang, "رقم موبايل مصري صحيح (01xxxxxxxxx).", "A valid Egyptian mobile (01xxxxxxxxx)."), plan: L(lang, "اختار باقة.", "Pick a plan."), phone_taken: L(lang, "الرقم ده مسجل بالفعل في شركة تانية.", "That number is already registered to another agency."), slug: L(lang, "مش قادر أعمل رابط للشركة دي؛ غيّر الاسم.", "Couldn't make a link for this agency name; change the name."), forbidden: L(lang, "مش مسموح.", "Not allowed.") }[r.error] || r.error;
      return ownerView(req, res, bad(msg), r.error === "forbidden" ? 403 : 400);
    }
    const link = r.url
      ? html`<p class="row" dir="ltr"><input readonly value="${r.url}" id="owner-start-link" aria-label="${L(lang, "لينك المالك", "Owner's link")}"> ${Kit.button({ type: "button", variant: "quiet", icon: "clipboard", label: L(lang, "نسخ", "Copy"), data: { copy: "#owner-start-link" } })}</p>`
      : html`<p class="muted">${L(lang, "اللينك مش متعمل: TELEGRAM_BOT_USERNAME مش متظبط.", "No link made: TELEGRAM_BOT_USERNAME isn't set.")}</p>`;
    return ownerView(req, res, html`<section class="ui-notice ok" role="status" data-new-agency-done="${r.agency.id}"><h2>${L(lang, `${r.agency.name} اتعملت (${r.agency.pilot ? "تجريبي" : "تجربة"}).`, `${r.agency.name} is created (${r.agency.pilot ? "pilot" : "trial"}).`)}</h2>
      <p>${L(lang, "ابعت اللينك ده للمالك بنفسك. يتفتح مرة واحدة، وبيفتح البوت؛ من البوت يفتح الموقع.", "Send this link to the owner yourself. It works once and opens the bot; from the bot the website opens.")}</p>${link}</section>`);
  }));

  // CRM owner only: a guided 14-day multi-seat pilot from a demo request (Office, paid_until = now + 14 days); the owner's start link is shown once.
  web.post("/owner/demos/:id/pilot", ownerOnly(async (req, res, lang) => {
    const id = idParam(req);
    const { rows } = id ? await pool.query("SELECT id, name, agency_name, phone_e164 FROM demo_requests WHERE id = $1 AND kind = 'demo'", [id]) : { rows: [] };
    if (!rows[0]) return ownerView(req, res, bad(L(lang, "الطلب مش موجود.", "Request not found.")), 404);
    const dr = rows[0];
    const r = await AgencyCreate.createAgency(pool, req.session.broker, { agency: dr.agency_name || dr.name, ownerName: dr.name, ownerPhone: dr.phone_e164, plan: "pilot14", demoId: dr.id });
    if (r.error) {
      const msg = { phone: L(lang, "رقم الطلب مش موبايل مصري.", "The request's number is not an Egyptian mobile."), phone_taken: L(lang, "الرقم ده مسجل بالفعل في شركة.", "That number is already registered to an agency."), demo: L(lang, "اتعمل تجريبي للطلب ده قبل كده.", "A pilot was already created for this request."), forbidden: L(lang, "مش مسموح.", "Not allowed.") }[r.error] || r.error;
      return ownerView(req, res, bad(msg), r.error === "forbidden" ? 403 : 409);
    }
    const link = r.url
      ? html`<p class="row" dir="ltr"><input readonly value="${r.url}" id="owner-start-link" aria-label="${L(lang, "لينك المالك", "Owner's link")}"> ${Kit.button({ type: "button", variant: "quiet", icon: "clipboard", label: L(lang, "نسخ", "Copy"), data: { copy: "#owner-start-link" } })}</p>`
      : html`<p class="muted">${L(lang, "اللينك مش متعمل: TELEGRAM_BOT_USERNAME مش متظبط.", "No link made: TELEGRAM_BOT_USERNAME isn't set.")}</p>`;
    return ownerView(req, res, html`<section class="ui-notice ok" role="status" data-new-agency-done="${r.agency.id}"><h2>${L(lang, `${r.agency.name}: تجريبي ${AgencyCreate.PILOT_DAYS} يوم اتعمل.`, `${r.agency.name}: ${AgencyCreate.PILOT_DAYS}-day pilot created.`)}</h2>
      <p>${L(lang, "ابعت اللينك ده للمالك بنفسك. يتفتح مرة واحدة.", "Send this link to the owner yourself. It works once.")}</p>${link}</section>`);
  }));

  // The owner decides on new places: approve as a new place, link to an existing one, or reject with a reason.
  const placeDone = (req, res, lang, r) => {
    const why = { name: ["لازم اسم.", "A name is needed."], area: ["لازم منطقة.", "An area is needed."], needs_area: ["لازم منطقة.", "An area is needed."], bad_subzone: ["المنطقة الفرعية مش تابعة للمنطقة دي.", "The sub-zone is not under that area."], coords: ["الإحداثيات مش صح.", "The coordinates are not valid."], reason: ["اكتب سبب الرفض.", "Write the reason."], duplicate: ["المكان ده موجود بالفعل.", "That place already exists."], no_place: ["اختار مكان موجود.", "Pick an existing place."], no_area: ["اختار منطقة موجودة.", "Pick an existing area."], has_children: ["المنطقة دي ليها مناطق فرعية.", "That area has sub-zones."], bad_parent: ["المنطقة التابعة لها مش مناسبة.", "That parent is not allowed."], not_pending: ["الطلب ده اتعمله قبل كده.", "This was already handled."] };
    if (r.error) return ownerView(req, res, bad(L(lang, ...(why[r.error] || why.not_pending))), r.error === "not_pending" ? 409 : 400);
    return ownerView(req, res, Kit.notice({ tone: "ok", text: `${L(lang, "اتحفظ", "Saved")}: ${r.name}`, data: { "place-done": "" } }));
  };
  web.post("/owner/places/:id/approve", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    return placeDone(req, res, lang, id ? await PlaceReview.approveCompound(pool, id, req.body) : { error: "not_pending" });
  }));
  web.post("/owner/places/:id/merge", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    return placeDone(req, res, lang, id ? await PlaceReview.mergeCompound(pool, id, req.body.into, { also: req.body.also }) : { error: "not_pending" });
  }));
  web.post("/owner/places/:id/reject", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    return placeDone(req, res, lang, id ? await PlaceReview.rejectName(pool, id, req.body.reason, { also: req.body.also }) : { error: "not_pending" });
  }));
  web.post("/owner/areas/:id/approve", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    return placeDone(req, res, lang, id ? await PlaceReview.approveArea(pool, id, req.body) : { error: "not_pending" });
  }));
  web.post("/owner/areas/:id/merge", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    return placeDone(req, res, lang, id ? await PlaceReview.mergeArea(pool, id, req.body.into) : { error: "not_pending" });
  }));
  web.post("/owner/areas/:id/reject", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    return placeDone(req, res, lang, id ? await PlaceReview.rejectArea(pool, id, req.body.reason) : { error: "not_pending" });
  }));

  web.post("/owner/signups/:id/approve", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await Signup.approve(pool, id) : { error: "not_pending" };
    if (r.error) return ownerView(req, res, bad(L(lang, "الطلب مش مستني.", "That request isn't waiting.")), 400);
    const b = r.broker;
    const text = b.preferred_lang === "en"
      ? `Hi ${b.name}! ${r.agency.name} is on Wehdat Hub: a ${Plans.TRIAL.days}-day free trial (1 user, ${Plans.TRIAL.units} units, ${Plans.TRIAL.credits} AI credits). Tap this link to start on Telegram (works once, for 7 days): ${r.url || ""}\nDaily work happens in the app and website.\n${require("../../lib/links").directPlanNote("en")}`
      : `أهلاً ${b.name}! ${r.agency.name} اتفعّلت على وحدات هب: ${Plans.TRIAL.days} يوم تجربة مجانية (مستخدم واحد، ${Plans.TRIAL.units} وحدة، ${Plans.TRIAL.credits} رصيد ذكاء اصطناعي). دوس على اللينك ده عشان تبدأ على تيليجرام (يشتغل مرة واحدة، لمدة ٧ أيام): ${r.url || ""}\nشغلك اليومي على التطبيق والموقع.\n${require("../../lib/links").directPlanNote("ar")}`;
    const wa = r.url ? Phone.waMeUrl(b.phone_number, text) : null;
    return ownerView(req, res, html`<section class="ui-notice ok" role="status" data-approved="${r.agency.id}"><h2>${L(lang, `${r.agency.name} اتوافق عليها؛ التجربة شغالة.`, `${r.agency.name} approved; the trial has started.`)}</h2>
${r.url ? html`<p class="row" dir="ltr"><input readonly value="${r.url}" id="start-link" aria-label="${L(lang, "لينك البداية", "Start link")}"> ${Kit.button({ type: "button", variant: "quiet", icon: "clipboard", label: L(lang, "نسخ", "Copy"), data: { copy: "#start-link" } })}</p>` : html`<p class="muted">${L(lang, "بوت تيليجرام مش متظبط (TELEGRAM_BOT_USERNAME).", "The Telegram bot isn't set up (TELEGRAM_BOT_USERNAME).")}</p>`}
${wa ? html`<p>${Kit.button({ href: wa, icon: "send", label: L(lang, "ابعته على واتساب", "Send on WhatsApp"), attrs: { target: "_blank", rel: "noopener noreferrer" } })}</p>` : ""}</section>`);
  }));

  web.post("/owner/signups/:id/reject", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await Signup.reject(pool, id) : { error: "not_pending" };
    return r.error ? ownerView(req, res, bad(L(lang, "الطلب مش مستني.", "That request isn't waiting.")), 400) : ownerView(req, res, ok(L(lang, `${r.agency.name} اترفضت.`, `${r.agency.name} rejected.`)));
  }));

  web.post("/owner/payments/:id/confirm", ownerOnly(async (req, res, lang) => {
    const id = idParam(req);
    const r = id ? await Billing.confirmPayment(pool, id, { received: req.body.received, allowShort: req.body.short === "1" }) : { error: "not_found" };
    if (r.error === "upgrade_first") return ownerView(req, res, bad(L(lang, "فيه ترقية مستنية للشركة دي. أكّدها أو الغيها الأول.", "An upgrade is waiting for this agency. Confirm or cancel it first.")), 409);
    if (r.error === "short_amount") return ownerView(req, res, bad(L(lang, "المبلغ أقل من المطلوب. علّم «اقبل أقل» وأكّد تاني لو عايز تفعّل.", "The amount is less than asked. Tick \"Accept less\" and confirm again to activate.")), 422, { receivedById: { [id]: req.body.received } });
    if (r.error === "invalid_amount") return ownerView(req, res, bad(L(lang, "اكتب المبلغ اللي وصل أرقام بس.", "Enter the amount received as a number.")), 422, { receivedById: { [id]: req.body.received } });
    if (r.error === "lock_gone") return ownerView(req, res, bad(errorText("lock_gone", lang)), 409);
    if (r.error === "upgrade_stale" || r.error === "not_allowed") return ownerView(req, res, bad(L(lang, "الدفع ده مبقاش ينفع يتأكد (الباقة أو الفترة أو السعر اتغيروا). لو الفلوس وصلت: ارفض الطلب وسجّل المبلغ من «مدّد الاشتراك».", "This payment can no longer be confirmed (the plan, period or price changed). If the money arrived, reject it and record the amount with Extend.")), 409);
    if (r.error === "seats_over") return ownerView(req, res, bad(L(lang, `الفريق فيه ${r.used} مستخدمين شغالين والباقة بتاخد ${r.limit}. مالك الشركة لازم يوقف ${r.remove} الأول، وبعدين أكّد الدفع.`, `The team has ${r.used} active people and the plan holds ${r.limit}. The agency owner must remove ${r.remove} first, then confirm the payment.`)), 409);
    if (r.error === "account_closed") return ownerView(req, res, bad(L(lang, "الحساب ده مقفول أو طلب حذفه اتأكد. الغي الدفع.", "This account is closed or its deletion was confirmed. Cancel the payment.")), 409);
    if (r.error) return ownerView(req, res, bad(L(lang, "الدفع ده مش مستني.", "That payment isn't waiting.")), 400);
    await BillingNotices.paymentConfirmed(pool, r).catch((e) => console.warn("Payment notice failed:", e.message));
    const off = r.payment.received_egp != null && r.payment.received_egp !== r.payment.amount_egp ? r.payment.received_egp - r.payment.amount_egp : 0;
    return ownerView(req, res, ok(L(lang, `${r.payment.reference} اتأكد.`, `${r.payment.reference} confirmed.`) + (off ? L(lang, off > 0 ? ` وصل ${off} ج.م زيادة.` : ` وصل ${-off} ج.م أقل.`, off > 0 ? ` ${off} EGP more than asked.` : ` ${-off} EGP less than asked.`) : "")));
  }));

  web.post("/owner/payment-channels", ownerOnly(async (req, res) => {
    await Billing.setSetting(pool, "payment_channels", { sms: req.body.sms === "1", telegram: req.body.telegram === "1" });
    return res.redirect(303, "/app/owner?tab=more&section=settings&saved=1#payment-settings");
  }));

  web.post("/owner/billing-notify-channels", ownerOnly(async (req, res) => {
    await Billing.setSetting(pool, "billing_notify_channels", {
      app: req.body.app === "1",
      email: req.body.email === "1",
      telegram: req.body.telegram === "1"
    });
    return res.redirect(303, "/app/owner?tab=more&section=settings&saved=1#payment-settings");
  }));

  web.post("/owner/payments/:id/cancel", ownerOnly(async (req, res, lang) => {
    const id = idParam(req);
    const r = id ? await Billing.cancelPayment(pool, id) : { error: "not_pending" };
    return r.error ? ownerView(req, res, bad(L(lang, "الدفع ده مش مستني.", "That payment isn't waiting.")), 400) : ownerView(req, res, ok(L(lang, `${r.payment.reference} اتلغى.`, `${r.payment.reference} cancelled.`)));
  }));

  web.post("/owner/payments/:id/reject", ownerOnly(async (req, res, lang) => {
    const id = idParam(req);
    const r = id ? await Billing.rejectPayment(pool, id, req.body.reason) : { error: "not_pending" };
    if (r.error) return ownerView(req, res, bad(r.error === "reason_missing" ? L(lang, "اكتب سبب الرفض.", "Write the reason.") : L(lang, "الدفع ده مش مستني.", "That payment isn't waiting.")), 400);
    await BillingNotices.paymentRejected(pool, r.payment).catch((e) => console.warn("Payment notice failed:", e.message));
    return ownerView(req, res, ok(L(lang, `${r.payment.reference} اترفض.`, `${r.payment.reference} rejected.`)));
  }));

  web.post("/owner/payments/:id/reopen", ownerOnly(async (req, res, lang) => {
    const id = idParam(req);
    const r = id ? await Billing.reopenPayment(pool, id) : { error: "not_expired" };
    return r.error ? ownerView(req, res, bad(["lock_gone", "account_closed", "plan_pending"].includes(r.error) ? errorText(r.error, lang) : L(lang, "الطلب ده مش منتهي.", "That request hasn't expired.")), 400) : ownerView(req, res, ok(L(lang, `${r.payment.reference} رجع للانتظار.`, `${r.payment.reference} is waiting again.`)));
  }));

  web.post("/owner/payments/:id/undo", ownerOnly(async (req, res, lang) => {
    const id = idParam(req);
    const r = id ? await OwnerAgencies.undoPayment(pool, req.session.broker, id) : { error: "not_found" };
    if (r.error) return ownerView(req, res, bad(T(lang, "undoFail")), 409, { tab: "money" });
    return res.redirect(303, `/app/owner/agencies/${r.payment.agency_id}?saved=1#plan-money`);
  }));

  web.post("/owner/agencies/:id/leave-reason", ownerOnly(async (req, res) => {
    const id = uuidParam(req);
    const r = id ? await OwnerAgencies.setLeaveReason(pool, req.session.broker, id, req.body.reason || null) : { error: "not_found" };
    return r.error ? notFound(req, res, page) : res.redirect(303, `/app/owner/agencies/${id}?saved=1#control`);
  }));

  web.post("/owner/payments/:id/refund", ownerOnly(async (req, res, lang) => {
    const id = idParam(req);
    const r = id ? await Support.refund(pool, req.session.broker, id) : { error: "not_found" };
    if (r.error === "gift") return ownerView(req, res, bad(L(lang, "مينفعش تسجّل استرداد لهدية مجانية.", "A free gift cannot be refunded.")), 422, { tab: "money" });
    if (r.error) return notFound(req, res, page);
    return res.redirect(303, `/app/owner/agencies/${r.payment.agency_id}?saved=1#plan-money`);
  }));

  web.get("/owner/payments.csv", ownerOnly(async (_req, res) => {
    res.set({ "Content-Disposition": 'attachment; filename="payments.csv"', "Cache-Control": "private, no-store" }).type("text/csv; charset=utf-8");
    return res.send(await Support.paymentsCsv(pool));
  }));

  web.get("/owner/payments/:id/receipt", ownerOnly(async (req, res, lang) => {
    const id = idParam(req);
    const p = id ? await Support.receipt(pool, id) : null;
    if (!p) return notFound(req, res, page);
    const rows = [[L(lang, "المرجع", "Reference"), p.reference], [L(lang, "الشركة", "Agency"), p.agency_name], [L(lang, "البيان", "For"), Pages.paymentWhat(p, lang)],
      ...(p.gift ? [[L(lang, "النوع", "Type"), L(lang, "هدية مجانية", "Free gift")]] : []),
      [L(lang, "المبلغ (ج.م)", "Amount (EGP)"), String(p.received_egp ?? p.amount_egp)], [L(lang, "التاريخ", "Date"), new Date(p.confirmed_at).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" })]];
    return page(req, res, { title: L(lang, "إيصال دفع", "Payment receipt"), body: html`<section class="ui-card stack"><h2>${L(lang, "إيصال دفع — وحدات هب", "Payment receipt — Wehdat Hub")}${p.gift ? html` ${Kit.tag({ text: L(lang, "هدية", "Gift") })}` : ""}</h2><table>${rows.map(([k, v]) => html`<tr><th>${k}</th><td dir="auto">${v}</td></tr>`)}</table><p class="muted">${L(lang, "ده مش فاتورة ضريبية.", "This is not a tax invoice.")}</p><div class="row">${Kit.button({ href: `/app/owner/agencies/${p.agency_id}#plan-money`, variant: "quiet", label: L(lang, "رجوع للشركة", "Back to agency") })}${Kit.button({ type: "button", variant: "main", label: L(lang, "طباعة", "Print"), data: { print: "1" } })}</div></section>` });
  }));

  web.post("/owner/agencies/:id/people/:person/sign-out", ownerOnly(async (req, res) => {
    const id = uuidParam(req);
    const r = id && UUID.test(req.params.person) ? await Support.signOut(pool, req.session.broker, id, req.params.person) : { error: "not_found" };
    return r.error ? notFound(req, res, page) : res.redirect(303, `/app/owner/agencies/${id}?saved=1#team`);
  }));

  web.post("/owner/agencies/:id/people/:person/phone", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id && UUID.test(req.params.person) ? await Support.setPhone(pool, req.session.broker, id, req.params.person, req.body.phone) : { error: "not_found" };
    if (r.error === "not_found") return notFound(req, res, page);
    if (r.error) return agencyView(req, res, lang, bad(T(lang, "phoneFail")), 422);
    return res.redirect(303, `/app/owner/agencies/${id}?saved=1#team`);
  }));

  web.get("/owner/payments/:id/proof", ownerOnly(async (req, res) => {
    const id = idParam(req);
    const proof = id ? await Billing.proofOf(pool, id) : null;
    if (!proof) return res.status(404).type("text/plain").send("Not found");
    return res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" }).type(proof.mime).send(proof.bytes);
  }));

  // Owner Support Desk actions (autocomplete fragment, attachments, reply, status/labels update).
  web.get("/owner/support/autocomplete", ownerOnly(async (req, res, lang) => {
    const q = String(req.query.q || "").trim();
    if (!q) return res.type("html").send("");
    const items = await SupportDesk.autocomplete(pool, q);
    return res.type("html").send(String(OwnerSupportDeskView.autocompleteList(items, lang)));
  }));
  web.get("/owner/support/:id/attachments/:msgId", ownerOnly(async (req, res) => {
    const att = await SupportDesk.getAttachment(pool, { ticketId: req.params.id, messageId: req.params.msgId, isOwner: true });
    if (!att) return res.status(404).type("text/plain").send("Not found");
    return res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" }).type(att.mime).send(att.bytes);
  }));
  web.post("/owner/support/:id/reply", ownerOnly(async (req, res) => {
    const r = await SupportDesk.addOwnerReply(pool, req.session.broker, req.params.id, {
      body: req.body?.body,
      status: req.body?.next_status || "waiting_user"
    });
    const back = typeof req.body?.back === "string" && req.body.back.startsWith("/app/owner") ? req.body.back : `/app/owner?tab=support&ticket=${req.params.id}`;
    if (r.error) return res.redirect(303, back);
    return res.redirect(303, back.includes("?") ? `${back}&saved=reply` : `${back}?saved=reply`);
  }));
  web.post("/owner/support/:id/update", ownerOnly(async (req, res) => {
    await SupportDesk.updateTicket(pool, req.session.broker, req.params.id, {
      status: req.body?.status,
      labels: req.body?.labels
    });
    const back = typeof req.body?.back === "string" && req.body.back.startsWith("/app/owner") ? req.body.back : `/app/owner?tab=support&ticket=${req.params.id}`;
    return res.redirect(303, back.includes("?") ? `${back}&saved=1` : `${back}?saved=1`);
  }));

  web.post("/owner/trials/:id/extend", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await Billing.extendTrial(pool, id, req.body.days) : { error: "not_found" };
    if (r.error) return ownerView(req, res, bad(L(lang, "مينفعش تمدّد دي.", "That trial can't be extended.")), 400);
    const until = new Date(r.agency.trial_ends_at).toISOString().slice(0, 10);
    return ownerView(req, res, ok(L(lang, `تجربة ${r.agency.name} اتمدّت لحد ${until}.`, `${r.agency.name}'s trial now ends ${until}.`)));
  }));

  web.post("/owner/grace/:id/extend", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await Billing.extendGrace(pool, id, req.body.days) : { error: "not_found" };
    if (r.error) return ownerView(req, res, bad(L(lang, "مينفعش تمدّد السماح دي (لازم باقة مدفوعة انتهت).", "That grace can't be extended (it needs a paid plan that ended).")), 400);
    const until = new Date(r.agency.grace_extra_until).toISOString().slice(0, 10);
    return ownerView(req, res, ok(L(lang, `سماح ${r.agency.name} اتمدّد لحد ${until}.`, `${r.agency.name}'s grace now runs to ${until}.`)));
  }));

  web.post("/owner/referrals/:id/:decision", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const approve = req.params.decision === "approve";
    const r = id ? approve ? await Referrals.approveReward(pool, id) : await Referrals.declineReward(pool, id) : { error: "not_waiting" };
    if (r.error) return ownerView(req, res, bad(r.error === "upgrade_first" ? errorText("upgrade_first", lang) : L(lang, "المكافأة دي مش مستنية.", "That reward isn't waiting.")), 400);
    if (approve) await BillingNotices.referralApproved(pool, r).catch((e) => console.warn("Referral notice failed:", e.message));
    return ownerView(req, res, ok(approve ? L(lang, "المكافأة اتضافت.", "Reward given.") : L(lang, "المكافأة اترفضت.", "Reward declined.")));
  }));

  web.post("/owner/referrals", ownerOnly(async (req, res, lang) => {
    const id = /^[0-9a-f-]{36}$/i.test(String(req.body.agency || "")) ? req.body.agency : null;
    const r = id ? await Referrals.link(pool, id, req.body.code) : { error: "referral" };
    const why = {
      referral: L(lang, "الكود ده مش موجود.", "That code doesn't exist."),
      self: L(lang, "الشركة مينفعش تدعي نفسها.", "An agency can't invite itself."),
      paid: L(lang, "الشركة دي دفعت قبل كده.", "That agency has already paid."),
      already: L(lang, "الشركة دي مربوطة بدعوة بالفعل.", "That agency is already linked to an invite.")
    };
    if (r.error) return ownerView(req, res, bad(why[r.error]), 400);
    return ownerView(req, res, ok(L(lang, `اتربطت بدعوة ${r.referrer.name}.`, `Linked to ${r.referrer.name}'s invite.`)));
  }));

  web.post("/owner/price-reading/:id", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await PriceReading.setForAgency(pool, id, req.body) : { error: "not_found" };
    if (r.error) return ownerView(req, res, bad(L(lang, `الصفحات رقم من 0 لـ ${Reading.MAX_PAGES_MONTH}.`, `Pages must be 0 to ${Reading.MAX_PAGES_MONTH}.`)), 400);
    return ownerView(req, res, ok(r.setting.enabled ? L(lang, `${r.agency.name}: القراية مفعّلة، من الرصيد.`, `${r.agency.name}: reading on (uses credits).`) : L(lang, `${r.agency.name}: القراية مقفولة.`, `${r.agency.name}: reading off.`)));
  }));

  const creditsDone = async (req, res, lang, r, done, fail) => {
    if (r.error) return ownerView(req, res, bad(fail), 400);
    return ownerView(req, res, ok(done));
  };

  /** Saves a price form and keeps what changed, old and new, in the owner's log. */
  const logged = async (req, list, save, type) => {
    const before = await list(pool);
    const r = await save(pool, req.body);
    if (!r.error) await OwnerAgencies.logChanges(pool, req.session.broker, type, before, await list(pool));
    return r;
  };

  web.post("/owner/credit-plans", ownerOnly(async (req, res, lang) =>
    creditsDone(req, res, lang, await logged(req, Credits.plans, Credits.savePlans, "owner_prices"), L(lang, "الباقات اتحفظت.", "Plans saved."), L(lang, "راجع أرقام الباقات: الاسم والسعر والمقاعد والوحدات والرصيد (ID الجديد حروف إنجليزي صغيرة وأرقام ومش مكرر).", "Check the plan numbers: names, price, seats, units, credits (a new ID is lowercase letters and digits and not already used)."))
  ));

  web.post("/owner/grace-ai", ownerOnly(async (req, res, lang) => {
    const n = /^\d{1,3}$/.test(String(req.body.grace_ai_pct || "").trim()) ? Number(req.body.grace_ai_pct) : null;
    if (n === null || n > 100) return creditsDone(req, res, lang, { error: true }, "", L(lang, "النسبة من 0 لـ 100.", "The share is 0 to 100."));
    await Billing.setSetting(pool, "grace_ai_pct", n);
    return creditsDone(req, res, lang, {}, L(lang, "النسبة اتحفظت.", "Share saved."), "");
  }));

  web.post("/owner/credit-bundles", ownerOnly(async (req, res, lang) =>
    creditsDone(req, res, lang, await logged(req, Credits.bundles, Credits.saveBundles, "owner_bundles"), L(lang, "الحزم اتحفظت.", "Bundles saved."), L(lang, "راجع أرقام الحزم: الاسم والسعر والرصيد.", "Check the bundle numbers: name, price, credits."))
  ));

  web.post("/owner/credit-actions", ownerOnly(async (req, res, lang) => {
    const r = await Credits.saveActionsAndRates(pool, req.body);
    if (!r.error) await Credits.refresh(pool);
    return creditsDone(req, res, lang, r, L(lang, "الرصيد لكل إجراء اتحفظ.", "Credits per action saved."), L(lang, "الأرقام غلط: الرصيد من 0 لـ 1000، وسعر الدولار والتكلفة أرقام موجبة.", "Invalid numbers: credits 0 to 1000; the rate and cost must be positive."));
  }));

  web.post("/owner/credit-requests/:id", ownerOnly(async (req, res, lang) => {
    const id = parseInt(req.params.id, 10);
    const approve = req.body.decision === "approve";
    const r = Number.isInteger(id) ? await Credits.decideRequest(pool, id, { approve, credits: parseInt(req.body.credits, 10) || null }) : { error: "not_pending" };
    if (r.ok) await BillingNotices.creditRequestDecided(pool, r.request).catch((e) => console.warn("Credit request notice failed:", e.message));
    return creditsDone(req, res, lang, r, approve ? L(lang, "اتوافق، والرصيد اتضاف.", "Approved, credits added.") : L(lang, "اترفض.", "Declined."), L(lang, "الطلب مش موجود أو اتقرر فيه قبل كده.", "That request is gone or already decided."));
  }));

  web.post("/owner/credit-grant", ownerOnly(async (req, res, lang) => {
    const id = /^[0-9a-f-]{36}$/i.test(String(req.body.agency || "")) ? req.body.agency : null;
    const r = id ? await Credits.grant(pool, id, req.body.credits, { note: String(req.body.note || "").slice(0, 100) || null }) : { error: "credits" };
    return creditsDone(req, res, lang, r, L(lang, "الرصيد اتضاف للشركة.", "Credits added to the agency."), L(lang, "اختار شركة ورصيد من 1 لـ 1,000,000.", "Pick an agency and credits from 1 to 1,000,000."));
  }));

  web.post("/owner/intake", ownerOnly(async (req, res, lang) => {
    const id = /^[0-9a-f-]{36}$/i.test(String(req.body.agency || "")) ? req.body.agency : null;
    const r = id ? await Intake.create(pool, id, { name: req.body.name, source: req.body.source, quietDays: req.body.quiet_days, pageId: req.body.page_id, pageToken: req.body.page_token }) : { error: "not_found" };
    if (r.error) {
      const msg = {
        fields: L(lang, "اكتب الاسم والمصدر والـ Page ID (أرقام) والتوكن.", "Fill in the name, source, Page ID (digits) and the token."),
        quiet_days: L(lang, "الأيام من 1 لـ 60.", "Quiet days must be 1 to 60."),
        page_token: L(lang, "فيسبوك رفض التوكن أو الـ Page ID. اتأكد إن التوكن بتاع نفس الصفحة وصلاحياته كاملة.", "Facebook rejected the token or Page ID. Check the token belongs to that Page and has all permissions."),
        subscribe: L(lang, "التوكن سليم بس الاشتراك في الصفحة فشل. اتأكد من صلاحية pages_manage_metadata.", "The token works but subscribing the Page failed. Check the pages_manage_metadata permission."),
        encryption_key: L(lang, "مفتاح تشفير التوكن (TOKEN_ENCRYPTION_KEY) مش متظبط على السيرفر.", "The token encryption key (TOKEN_ENCRYPTION_KEY) is not set on the server."),
        duplicate: L(lang, "الصفحة دي مربوطة بالفعل.", "That Page is already connected."),
        not_found: L(lang, "الشركة مش موجودة.", "Agency not found.")
      }[r.error];
      return ownerView(req, res, bad(msg), 400);
    }
    return ownerView(req, res, ok(L(lang, `صفحة «${r.intake.page_name || r.intake.page_id}» اتربطت بـ ${r.agency.name}. دوس تجربة وبعدها جرّب Lead Ads Testing Tool.`, `Page "${r.intake.page_name || r.intake.page_id}" is connected to ${r.agency.name}. Press Test, then try Meta's Lead Ads Testing Tool.`)));
  }));

  web.post("/owner/intake/:id/test", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await Intake.testIntake(pool, id) : { ok: false, error: "not_found" };
    if (r.ok) return ownerView(req, res, ok(L(lang, `التجربة نجحت: التوكن شغال والصفحة «${r.name || ""}» مشتركة في الليدز. مفيش ليد اتسجل.`, `Test passed: the token works and Page "${r.name || ""}" is subscribed to leads. No lead was saved.`)));
    const msg = r.error === "not_subscribed"
      ? L(lang, "التوكن شغال بس الصفحة مش مشتركة في leadgen. دوس حدّث التوكن.", "The token works but the Page is not subscribed to leadgen. Press Update token.")
      : r.error === "page_token"
        ? L(lang, "فيسبوك رفض التوكن (يمكن انتهى). هات توكن جديد ودوس حدّث التوكن.", "Facebook rejected the token (it may have expired). Get a new token and press Update token.")
        : L(lang, "التجربة فشلت: الربط متوقف أو مش موجود.", "Test failed: the connection is stopped or missing.");
    return ownerView(req, res, bad(msg), 400);
  }));

  web.post("/owner/intake/:id/token", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await Intake.updateToken(pool, id, req.body.page_token) : { error: "not_found" };
    if (r.error) {
      const msg = {
        fields: L(lang, "الصق التوكن الجديد (من غير مسافات).", "Paste the new token (no spaces)."),
        page_token: L(lang, "فيسبوك رفض التوكن الجديد. اتأكد إنه بتاع نفس الصفحة وصلاحياته كاملة.", "Facebook rejected the new token. Check it belongs to that Page and has all permissions."),
        subscribe: L(lang, "التوكن سليم بس الاشتراك في الصفحة فشل. اتأكد من صلاحية pages_manage_metadata.", "The token works but subscribing the Page failed. Check the pages_manage_metadata permission."),
        encryption_key: L(lang, "مفتاح تشفير التوكن (TOKEN_ENCRYPTION_KEY) مش متظبط على السيرفر.", "The token encryption key (TOKEN_ENCRYPTION_KEY) is not set on the server."),
        not_found: L(lang, "الربط متوقف أو مش موجود.", "The connection is stopped or missing.")
      }[r.error];
      return ownerView(req, res, bad(msg), 400);
    }
    return ownerView(req, res, ok(L(lang, `التوكن اتغيّر والربط رجع شغال لـ «${r.intake.name}».`, `Token updated and "${r.intake.name}" is connected again.`)));
  }));

  web.post("/owner/intake/:id/revoke", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await Intake.revoke(pool, id) : { error: "not_found" };
    return r.error ? ownerView(req, res, bad(L(lang, "الربط متوقف بالفعل.", "That connection is already stopped.")), 400) : ownerView(req, res, ok(L(lang, `«${r.intake.name}» اتوقف والتوكن اتمسح.`, `"${r.intake.name}" stopped and its token deleted.`)));
  }));

  web.post("/owner/pay-to", ownerOnly(async (req, res, lang) => {
    // Where agencies send their money: only from a fresh sign-in, with the old and new value kept and the owner told.
    if (Date.now() - new Date(req.session.signedInAt).getTime() > 30 * 60 * 1000) {
      return ownerView(req, res, bad(L(lang, "لأمانك، اخرج وادخل تاني وبعدين غيّر بيانات الدفع.", "For your safety, sign out and in again, then change the payment details.")), 403, { tab: "more", section: "settings" });
    }
    const { id, agency_id } = req.session.broker;
    const change = await Billing.savePayTo(pool, { instapay: req.body.instapay, bank: req.body.bank });
    await Audit.record(pool, { agencyId: agency_id, brokerId: id, action: "pay_to_changed", payload: change });
    ErrorReports.alertOwner("Warning: the payment details agencies transfer to were changed. If this was not you, check them now.", { category: "security", pool }).catch(() => {});
    return ownerView(req, res, ok(L(lang, "اتحفظ.", "Saved.")));
  }));
}

module.exports = { register };
