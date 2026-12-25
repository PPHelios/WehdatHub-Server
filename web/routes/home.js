// web/routes/home.js — /app/ home of a signed-in broker
"use strict";

const Authz = require("../../lib/authz");
const Kit = require("../views/kit");

const { html, raw, navFor } = require("../html");
const Swallow = require("../../lib/swallow");
const { icon } = require("../icons");
const { searchBar } = require("../views/searchBar");
const kit = require("../views/kit");
const { arCount } = require("../../domain/arabicCount");
const Dash = require("../../services/dashboards");
const Onboarding = require("../../services/onboarding");
const Today = require("../../services/today");
const TodayCards = require("../todayCards");
const DailyList = require("../../services/dailyList");
const Checklist = require("../../domain/checklist");
const { firstStepsCard } = require("../views/firstSteps");
const Sample = require("../../services/sampleOffice");
const Tour = require("../../domain/tour");
const SAMPLE_COOKIE = { path: "/app", httpOnly: true, sameSite: "lax", secure: require("../../lib/links").siteOrigin().startsWith("https:") };

function register(web, { pool, page }) {
  web.post("/onboarding/welcome", async (req, res) => {
    await Onboarding.closeWelcome(pool, req.session.broker);
    return res.redirect(303, "/app/");
  });
  // Settings → First steps: the list is back on Home.
  // Into the sample office and back (services/sampleOffice.js): only a cookie for this browser changes.
  // ?tour=1 goes in at the guided tour's first stop (domain/tour.js).
  web.get("/sample", (req, res) => {
    const { broker } = req.session;
    if (broker.sample_ready) res.cookie(Sample.COOKIE, broker.id, SAMPLE_COOKIE);
    const first = broker.sample_ready && req.query.tour === "1" ? Tour.build(broker)[0] : null;
    return res.redirect(303, first ? Tour.withStop(first.href, 1) : "/app/");
  });
  web.get("/sample/exit", (_req, res) => {
    res.clearCookie(Sample.COOKIE, SAMPLE_COOKIE);
    return res.redirect(303, "/app/");
  });

  web.get("/onboarding/steps", async (req, res) => {
    await Onboarding.reopen(pool, req.session.broker);
    return res.redirect(303, "/app/");
  });
  // A step that opening its page completes: ticked, then opened.
  web.get("/onboarding/step/:id", async (req, res, next) => {
    if (!(await Onboarding.markSeen(pool, req.session.broker, req.params.id))) return next();
    return res.redirect(303, Checklist.HREFS[Checklist.STEPS[req.params.id].target]);
  });
  // The first steps' Telegram step: the broker links their own account.
  web.get("/onboarding/telegram", async (req, res) => {
    const url = await Onboarding.telegramLink(pool, req.session.broker);
    return res.redirect(303, url || "/app/settings");
  });
  // More: sections outside the bottom bar, plus language, support and Sign out.
  web.get("/more", (req, res) => {
    const { broker } = req.session;
    const en = broker.preferred_lang === "en";
    const sections = navFor(broker);
    const support = Onboarding.supportUrl();
    const row = (href, ic, label, extra = "", cls = "") => html`<li${cls ? raw(` class="${cls}"`) : ""}><a class="listrow" href="${href}"${extra}>${icon(ic)}<span>${label}</span></a></li>`;
    return page(req, res, {
      title: en ? "More" : "المزيد",
      body: html`${Kit.pageHeading({ title: en ? "More" : "المزيد" })}
<a class="ui-card more-profile" href="/app/settings"><span class="more-avatar" aria-hidden="true">${[...(broker.name || "?")][0]}</span><span><strong>${broker.name}</strong><span class="muted">${req.session.agency?.name}</span></span></a>
${sections.length ? html`<section class="ui-card list"><ul class="rows">${sections.map((n) => row(n.href, n.icon, en ? n.en : n.ar, "", n.desktop ? "desktop-only" : ""))}</ul></section>` : ""}
<section class="ui-card list"><ul class="rows">
  <li><a class="listrow" data-lang-switch href="?lang=${en ? "ar" : "en"}" hreflang="${en ? "ar" : "en"}" lang="${en ? "ar" : "en"}">${icon("globe")}<span>${en ? "عربي" : "English"}</span></a></li>
  <li><div class="listrow theme-row" data-theme-row>${icon("sun")}<span>${en ? "Appearance" : "المظهر"}</span><span class="row">
    ${Kit.chip({ text: en ? "System" : "النظام", attrs: { "data-theme-set": "system" } })}
    ${Kit.chip({ text: en ? "Light" : "فاتح", attrs: { "data-theme-set": "light" } })}
    ${Kit.chip({ text: en ? "Dark" : "داكن", attrs: { "data-theme-set": "dark" } })}</span></div></li>

  ${support ? html`<li><a class="listrow" href="${support}" target="_blank" rel="noopener" data-support>${icon("support")}<span>${en ? "Talk to a person" : "كلّم حد من فريقنا"}</span></a></li>` : ""}
  <li><form method="post" action="/app/logout" class="logout"><button type="submit" class="listrow danger">${icon("logout")}<span>${en ? "Sign out" : "خروج"}</span></button></form></li>
</ul></section>`
    });
  });
  // The + button: everything a broker adds, one tap each.
  web.get("/add", (req, res) => {
    const en = req.session.broker.preferred_lang === "en";
    const tile = (href, ic, title, sub, cls = "") => html`<a class="tile-link${cls ? " " + cls : ""}" href="${href}">${icon(ic, 28)}<span><b>${title}</b><span class="muted">${sub}</span></span></a>`;
    const canImportUnits = Authz.isManager(req.session.broker) || Authz.isDataEntry(req.session.broker);
    return page(req, res, {
      title: en ? "Add" : "إضافة",
      body: html`${Kit.pageHeading({ title: en ? "Add" : "إضافة" })}
<div class="tiles">
  ${tile("/app/units/new", "mic", en ? "Add a unit" : "إضافة وحدة", en ? "Speak, paste a description, or fill the form" : "سجّل فويس، حط الوصف هنا، أو اكتب البيانات")}
  ${tile("/app/leads/new", "leads", en ? "New lead" : "ليد جديد", en ? "Paste the client's message or type it" : "انسخ رسالة الليد وحطّها هنا أو اكتبها")}
  ${tile("/app/deals/new", "deal", en ? "Record a deal" : "سجّل صفقة", en ? "Unit, client and commission" : "الوحدة والليد والعمولة")}
  ${canImportUnits ? tile("/app/import", "import", en ? "Import units" : "استيراد وحدات", en ? "Excel sheet, group posts or chat export" : "شيت إكسيل، بوستات الجروبات أو تصدير الشات", "desktop-only") : ""}
  ${tile("/app/leads/import", "import", en ? "Import leads" : "استيراد ليدز", en ? "CSV or Excel from Facebook or your sheet" : "ملف من فيسبوك أو شيتك", "desktop-only")}
</div>`
    });
  });
  async function crmHome(req, res) {
    const { broker } = req.session;
    const en = broker.preferred_lang === "en";
    const alerts = await require("../../lib/notifications").recentOfKind(pool, broker, "system_alert", 8);
    const when = (d) => new Date(d).toLocaleString(en ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", dateStyle: "medium", timeStyle: "short" });
    return page(req, res, {
      title: en ? "App" : "التطبيق",
      body: html`${Kit.pageHeading({ title: en ? "WehdatHub app" : "تطبيق WehdatHub" })}
<div class="tiles">
  <a class="tile-link" href="/app/owner">${icon("chart", 28)}<span><b>${en ? "Tracking" : "المتابعة"}</b><span class="muted">${en ? "Agencies, plans, credits, payments" : "الشركات والباقات والرصيد والمدفوعات"}</span></span></a>
  <a class="tile-link" href="/app/failures">${icon("gauge", 28)}<span><b>${en ? "Failures" : "الأخطاء"}</b><span class="muted">${en ? "Failed and refused actions, with reasons" : "العمليات اللي فشلت أو اترفضت بالسبب"}</span></span></a>
  <a class="tile-link" href="/app/owner/board">${icon("gauge", 28)}<span><b>${en ? "Board" : "اللوحة"}</b><span class="muted">${en ? "Money, AI, performance, search, operations" : "الفلوس والذكاء الاصطناعي والأداء والبحث والتشغيل"}</span></span></a>
</div>
<section class="ui-card" data-app-alerts>
  <h2>${en ? "Latest app alerts" : "آخر تنبيهات التطبيق"}</h2>
  ${alerts.length
    ? html`<ul class="rows">${alerts.map((a) => html`<li><a class="listrow" href="/app/notifications"><span>${a.title}</span><span class="muted" dir="ltr">${when(a.created_at)}</span></a></li>`)}</ul>`
    : html`<p class="muted">${en ? "Nothing to report." : "مفيش حاجة تستدعي الانتباه."}</p>`}
</section>`
    });
  }
  // Open pages refresh their CSRF token from here (web/static/app.js) so a form left open still saves.
  web.get("/csrf", (req, res) => res.json({ csrf: req.session.csrf }));
  web.get("/", async (req, res) => {
    const { broker, agency } = req.session;
    // The CRM owner has no agency work to start the day with: their first page is the app's tracking and its alerts.
    if (require("../../lib/authz").isCrmOwner(broker)) return crmHome(req, res);
    const en = broker.preferred_lang === "en";
    const now = new Date();
    const work = TodayCards.priorities(pool, broker, now, req.query.scope, en, req.query.search === "1");
    // The live card follows the Home's scope: on Me only the viewer's own new leads (the app's rule).
    const homeScope = Today.homeScope(broker, req.query.scope);
    const solo = broker.workspace?.mode === "solo";
    const live = () => require("../../services/liveLeads").forHome(pool, broker, now, { own: homeScope === "me" && !solo }).catch(Swallow.logged(pool, "home.live", null));
    if (req.query.live === "1" && req.get("HX-Request") === "true") {
      return res.set("Cache-Control", "private, no-store").type("html").send(String(TodayCards.liveLeadsCard(await live(), en, req.session.csrf, homeScope, homeAddress(homeScope, req.query))));
    }
    if (req.query.priorities === "1" && req.get("HX-Request") === "true") {
      return res.set("Cache-Control", "private, no-store").type("html").send(String(await work));
    }
    const agenda = ["calls", "viewings"].includes(req.query.agenda) ? req.query.agenda : "all";
    const window = ["today", "week", "month"].includes(req.query.window) ? req.query.window : "week";
    const scope = Today.homeScope(broker, req.query.scope);
    const taskPage = Math.min(10000, Math.max(0, parseInt(req.query.tasks, 10) || 0));
    const [canAdd, actions, steps, day, figures, liveLeads, unassignedLeases, reminder, start] = await Promise.all([
      require("../../services/unitRights").mayWrite(pool, broker), work, Onboarding.checklistFor(pool, broker, now).catch(Swallow.logged(pool, "home.steps", null)),
      Today.build(pool, broker, now, { taskOffset: taskPage * 8, taskLimit: 8, agenda, scope }).catch(Swallow.logged(pool, "home.brief", null)),
      Today.performance(pool, broker, now, scope, window).catch(Swallow.logged(pool, "home.performance", null)),
      live(),
      require("../../services/leases").unassignedCount(pool, broker).catch(Swallow.logged(pool, "home.unassigned", null)),
      scope === "me" ? null : Today.reminderFor(pool, broker, now).catch(Swallow.logged(pool, "home.reminder", null)),
      agenda === "all" ? DailyList.forHome(pool, broker, now, scope).catch(Swallow.logged(pool, "home.start", { failed: true })) : null
    ]);
    // A later agenda page that a save just emptied shows the page before it (the refresh after a save follows this too).
    if (taskPage > 0 && day && !(day.failed || []).includes("agenda") && !day.tasks.length) {
      return res.redirect(303, homeAddress(scope, { ...req.query, tasks: String(taskPage - 1) }));
    }
    return page(req, res, { title: en ? "Today" : "اليوم", body: require("../html").html`${steps?.open ? "" : require("../views/coach").coachTip("hubTabs", broker, en ? "en" : "ar")}${raw(String(todayPage({ broker, agency, actions, steps, day, now, en, taskPage, agenda, canAdd, scope, window, figures, liveLeads, unassignedLeases, reminder, start: DailyList.shown(start, liveLeads), csrf: req.session.csrf })))}` });
  });

  // Leases being tracked: the broker's own, a team lead's team, or all for managers (services/leases.js list).
  web.get("/leases", async (req, res) => {
    const { broker } = req.session;
    const en = broker.preferred_lang === "en";
    const Leases = require("../../services/leases");
    const people = await Leases.assignees(pool, broker);
    const unassigned = Boolean(people) && req.query.unassigned === "1";
    // Home's leases tile opens exactly its list: expired, ending soon, or nobody following, in the Home's scope.
    const status = ["expired", "soon"].includes(req.query.status) ? req.query.status : null;
    const scope = ["agency", "team", "me"].includes(req.query.scope) ? req.query.scope : undefined;
    const rows = await Leases.list(pool, broker, { unassigned, expired: status === "expired", soon: status === "soon", scope });
    const open = people ? (unassigned ? rows.length : rows.filter((z) => z.unassigned && !z.done).length) : 0;
    const card = (z) => html`<a class="ui-card tracking-record tracking-lease" href="/app/units/${encodeURIComponent(z.code)}#lease" data-lease-row="${z.code}"><div class="row between"><span class="tracking-title">${icon("key", 17)} <bdi><b>${z.code}</b></bdi> <span class="muted">${z.tenant_name || "—"} · ${z.unassigned ? (en ? "No one following" : "من غير مسؤول") : z.broker_name}</span></span><span class="ui-pill ${z.done ? "ok" : z.daysLeft <= 60 ? "bad" : "info"}">${z.done ? icon("check", 14) : z.daysLeft < 0 ? (en ? "Ended" : "خلص") : en ? `${z.daysLeft} days` : `${z.daysLeft} يوم`}</span></div><div class="muted ui-small">${z.ownerName ? `${en ? "Owner" : "المالك"}: ${z.ownerName} · ` : ""}<bdi dir="ltr">${z.end.toISOString().slice(0, 10)}</bdi></div></a>`;
    const list = html`<div class="stack" data-leases>${rows.map((z, i) => (people && !z.done ? html`${kit.checkbox({ name: "codes", value: z.code, checked: unassigned && i < 200, label: z.code })}${card(z)}` : card(z)))}</div>`;
    const refused = ["codes", "assignee", "lease_private", "lease_too_many"].includes(req.query.error) ? require("../../lib/errorText").of(req.query.error, en ? "en" : "ar") : "";
    const kept = /^[1-9]\d{0,2}$/.test(String(req.query.kept || "")) ? Number(req.query.kept) : 0;
    return page(req, res, {
      title: en ? "Leases" : "العقود",
      body: html`${Kit.pageHeading({ title: en ? "Leases" : "العقود", glyph: "key" })}
${refused ? kit.notice({ tone: "bad", text: refused, data: { "lease-error": true } }) : ""}
${kept ? kit.notice({ tone: "warn", text: en ? `${kept} private lease${kept === 1 ? "" : "s"} stayed where ${kept === 1 ? "it was" : "they were"}` : kept === 1 ? "عقد خاص فضل مكانه" : kept === 2 ? "عقدين خاصين فضلوا مكانهم" : kept <= 10 ? `${kept} عقود خاصة فضلت مكانها` : `${kept} عقد خاص فضلوا مكانهم`, data: { "lease-kept": true } }) : ""}
${people && (open || unassigned) ? html`<p>${kit.button({ href: `/app/leases${unassigned ? "" : "?unassigned=1"}`, variant: "quiet", size: "sm", label: unassigned ? (en ? "All leases" : "كل العقود") : `${en ? "Unassigned" : "من غير مسؤول"} (${open})` })}</p>` : ""}
${!rows.length
  ? Kit.emptyState({ lang: en ? "en" : "ar", text: en ? "No leases here yet." : "مفيش عقود هنا.", retry: false, action: kit.button({ href: "/app/units", variant: "quiet", label: en ? "Browse units" : "شوف الوحدات" }) })
  : people
    ? html`<form method="post" action="/app/leases/assign" class="stack"><input type="hidden" name="_csrf" value="${req.session.csrf}">${unassigned ? html`<input type="hidden" name="unassigned" value="1">` : ""}${list}
${kit.select({ name: "brokerId", label: en ? "Assign the selected to" : "المسؤول", options: people.map((p) => [p.id, `${p.name} (${p.open_leads} ${en ? "leads" : "ليد"} · ${p.leases} ${en ? "leases" : "عقود"})${p.role === "data_entry" ? (en ? " · data entry" : " · مدخل بيانات") : ""}`]) })}
${kit.formActions({ primary: kit.button({ label: en ? "Assign" : "حدد المسؤول" }), secondary: [kit.button({ label: en ? "Share equally" : "وزّع بالتساوي", variant: "quiet", name: "distribute", value: "1" })] })}</form>`
    : list}`
    });
  });

  web.post("/leases/assign", async (req, res) => {
    if (!(await require("../../services/unitRights").mayWrite(pool, req.session.broker))) return res.status(403).send(req.session.broker.preferred_lang === "en" ? "Not allowed." : "مش مسموح.");
    const out = await require("../../services/leases").assign(pool, req.session.broker, { codes: [].concat(req.body.codes || []), brokerId: req.body.brokerId, distribute: req.body.distribute === "1" });
    if (out.error === "forbidden") return res.sendStatus(403);
    const query = [req.body.unassigned === "1" && "unassigned=1", out.error && `error=${out.error}`, out.kept && `kept=${out.kept}`].filter(Boolean).join("&");
    return res.redirect(303, `/app/leases${query ? `?${query}` : ""}`);
  });
}

/** One failure line per section, always with one retry button (it reloads the same address: scope, window, filter and page stay). */
const FAILED = {
  agenda: ["مواعيدك", "your agenda"],
  ops: ["المتابعات", "follow-ups"],
  approvals: ["الطلبات", "requests"],
  money: ["الأرقام", "the figures"],
  oldUnits: ["الوحدات", "units"],
  coldCalls: ["المكالمات", "calls"],
  leases: ["العقود", "leases"]
};
function failedLine(key, en) {
  const [ar, eng] = FAILED[key] || FAILED.ops;
  return html`<div class="ui-card" role="alert" data-section-error="${key}"><p>${en ? `We can't show ${eng} right now.` : `مش قادرين نعرض ${ar} دلوقتي.`}</p>${Kit.button({ type: "button", label: en ? "Try again" : "جرّب تاني", variant: "quiet", size: "sm", data: { retry: true } })}</div>`;
}

const fmtTime = (d, en) => new Date(d).toLocaleTimeString(en ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit" });
const fmtDay = (d, en) => new Date(d).toLocaleDateString(en ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", weekday: "long", day: "numeric", month: "long" });

/** The Home address with its scope, period, agenda filter and page, as the page reads them (the page and its forms come back to it). */
function homeAddress(scope, q = {}) {
  const window = ["today", "week", "month"].includes(q.window) ? q.window : "week";
  const agenda = ["calls", "viewings"].includes(q.agenda) ? q.agenda : "all";
  const tasks = Math.min(10000, Math.max(0, parseInt(q.tasks, 10) || 0));
  return `/app/?scope=${encodeURIComponent(scope)}&window=${window}&agenda=${agenda}&tasks=${tasks}`;
}

/** Today: the broker's day at a glance (counts, then the people who need them now with Call and WhatsApp). */
function todayPage({ broker, agency, actions, steps, day, now, en, taskPage, agenda, canAdd, scope, window, figures, liveLeads = null, unassignedLeases = 0, reminder = null, start = null, csrf = "" }) {
  // Nothing is filled in silently: a whole brief that failed marks every section as failed, so none reads as "all clear".
  const d = day || { failed: Today.SECTIONS, counts: { followUpsToday: 0, viewings: 0, newLeads: 0 }, tasks: [], moreTasks: 0, cards: {} };
  const failed = new Set(d.failed || []);
  if (unassignedLeases === null) failed.add("leases");
  const sectionError = (key) => failedLine(key, en);
  const chips = {
    late: [en ? "Late" : "متأخرة", "bad", (t) => (t.at ? fmtDay(t.at, en) : "")],
    viewing: [en ? "Showing" : "معاينة", "ok", (t) => `${fmtTime(t.at, en)}${t.unitCode ? ` · ${t.unitCode}` : ""}`],
    hot: [en ? "Very interested" : "مهتم جداً", "warn", () => (en ? "Opened your link" : "فتح الرابط اللي بعته")],
    call: [en ? "Call" : "مكالمة", "info", (t) => fmtTime(t.at, en)],
    matches: [null, "info", () => (en ? "New units fit this client" : "وحدات جديدة تناسب الليد")]
  };
  const tasks = d.tasks.map((t) => {
    const [chip, cls, note] = chips[t.kind];
    return { ...t, chip: t.kind === "matches" ? (en ? `${t.matches} new matches` : `${t.matches} وحدة مناسبة`) : chip, dot: cls, note: note(t) };
  });
  const shown = tasks;
  const taskLink = (index, filter = agenda) => `/app/?scope=${scope}&window=${window}&agenda=${filter}&tasks=${index}#my-tasks`;
  // Where this page's forms come back to, and what its sections reload after a save ("homeChanged").
  const back = homeAddress(scope, { window, agenda, tasks: taskPage });
  const filters = [["all", en ? "Start here" : "ابدأ من هنا"], ["calls", en ? "Calls" : "مكالمات"], ["viewings", en ? "Viewings" : "معاينات"]];
  const taskIcons = { viewing: "calendar", call: "phone", late: "bell", hot: "star", matches: "units" };
  const greet = en ? `Hello ${broker.name}` : `أهلاً ${broker.name}`;
  // Team and Company have no agenda: only the viewer's own showing within the hour, labelled Me. "Me" keeps the agenda
  // (the same rule as the app's home).
  const ownerView = scope !== "me";
  const mins = reminder ? Math.max(0, Math.round((new Date(reminder.at).getTime() - now.getTime()) / 60000)) : 0;
  const reminderRow = reminder ? html`<a class="ui-card home-reminder" href="/app/leads/${encodeURIComponent(reminder.ref)}" data-home-reminder>${icon("calendar", 18)}<span>${en ? "Me · Showing with " : "أنا · معاينة مع "}<bdi>${reminder.name || reminder.ref}</bdi> ${mins === 0 ? (en ? "now" : "دلوقتي") : en ? `in ${mins} min` : `بعد ${arCount(mins, "دقيقة", "دقيقتين", "دقايق", "دقيقة")}`}</span></a>` : "";
  const performanceSection = html`<section class="stack" data-home-performance>${TodayCards.performance({ broker, scope, window, agenda, figures, en })}</section>`;
  // Company view: the live card of leads waiting for a broker sits under what needs attention, not above it.
  const company = Dash.isManager(broker) && scope === "agency";
  const entry = require("../../lib/authz").isDataEntry(broker);
  // First on an empty day, or when they asked for it again; under the day's work otherwise.
  const stepsFirst = Boolean(steps?.reopened || (!shown.length && !start?.items?.length));
  return html`<section class="today-head home-header">
  <div class="row between"><div class="grow">${Kit.pageHeading({ title: greet })}
  <span class="today-meta">${fmtDay(now, en)} · ${agency.name}</span>
  </div>${Kit.button({ href: "/app/leads/new", icon: "plus", label: en ? "Add lead" : "ضيف ليد" })}</div>
  ${searchBar({ lang: en ? "en" : "ar", label: en ? "Search" : "بحث", placeholder: en ? "Search: 3-bed flat in New Cairo under 5M" : "دوّر: شقة 3 غرف في التجمع تحت 5 مليون" })}
  <div class="ui-row home-search-links">${Kit.button({ href: "/app/search", variant: "quiet", size: "sm", icon: "search", label: en ? "Search with filters" : "بحث بالفلاتر" })}${require("../../lib/authz").isDataEntry(broker) ? "" : Kit.button({ href: "/app/ask", variant: "quiet", size: "sm", icon: "chat", label: en ? "Ask the assistant" : "اسأل المساعد" })}</div>
</section>
${reminderRow}
${TodayCards.performance({ broker, scope, window, agenda, figures, en, part: "scope" })}
${stepsFirst ? firstStepsCard(steps, en ? "en" : "ar", { sample: broker.sample_ready }) : ""}
<div class="today-workspace">
${company ? "" : TodayCards.liveLeadsCard(liveLeads, en, csrf, scope, back)}
${ownerView || entry ? TodayCards.startHere(start, { en, csrf, back, scope }) : html`<section class="stack" id="my-tasks" data-today hx-get="${back}" hx-select="[data-today]" hx-trigger="homeChanged from:body" hx-swap="outerHTML">
  <div class="row between"><h2 tabindex="-1">${en ? "My agenda today" : "مواعيدي النهارده"}</h2>
    <nav class="ui-seg agenda-tabs" aria-label="${en ? "Filter agenda" : "فلتر المواعيد"}">${filters.map(([key,label]) => html`<a href="${taskLink(0,key)}"${agenda === key ? raw(' aria-current="page"') : ""}>${label}</a>`)}</nav>
  </div>
  ${agenda === "all" && start && !start.failed && start.items.length
    ? html`${failed.has("agenda") ? sectionError("agenda") : ""}${TodayCards.startRows(start, { en, csrf, back })}`
    : agenda === "all" && start?.failed ? sectionError("agenda")
    : agenda !== "all" && shown.length
    ? shown.map(
        (t) => html`<article class="ui-card task" data-task="${t.ref}"${t.nextViewing ? raw(" data-next-viewing") : ""}>
    <a class="grow" href="/app/leads/${t.ref}">
      <span class="agenda-icon ${t.dot}">${icon(taskIcons[t.kind], 17)}</span>
      <span><b>${t.name || t.ref}</b><span class="muted"><span class="ui-dot ${t.dot}">${t.nextViewing ? (en ? "Next viewing" : "المعاينة الجاية") : t.chip}</span> · <bdi>${t.note}</bdi></span></span>
    </a>
    <div class="row actions">
      ${t.phone ? html`<a class="ui-iconbtn" href="tel:+${String(t.phone).replace(/\D/g, "")}" aria-label="${en ? "Call" : "اتصال"}" title="${en ? "Call" : "اتصال"}">${icon("phone", 16)}</a><a class="ui-iconbtn" href="https://wa.me/${String(t.phone).replace(/\D/g, "")}" target="_blank" rel="noopener" aria-label="${en ? "WhatsApp" : "واتساب"}" title="${en ? "WhatsApp" : "واتساب"}">${icon("chat", 16)}</a>` : ""}
      <a class="ui-iconbtn" href="/app/leads/${t.ref}" aria-label="${en ? "Open" : "افتح"}">${icon("back", 17)}</a>
    </div>
  </article>`
      )
    : failed.has("agenda")
      ? sectionError("agenda")
      : taskPage ? html`${Kit.button({ href: `${taskLink(0)}`, label: en ? "Return to current tasks" : "ارجع للمهام الحالية", variant: "quiet" })}`
      : agenda === "calls" ? html`<div class="ui-guidance" data-empty-calls><p>${en ? "No calls due today" : "مفيش مكالمات مطلوبة النهارده"}</p><a href="${taskLink(0,"all")}">${en ? "Show all" : "عرض الكل"}</a></div>`
      : agenda === "viewings" ? html`<div class="ui-guidance" data-empty-viewings><p>${en ? "No showings today" : "مفيش معاينات النهارده"}</p><a href="${taskLink(0,"all")}">${en ? "Show all" : "عرض الكل"}</a></div>`
      : failed.size ? html`<div class="ui-guidance"><p>${en ? "Nothing due in your agenda." : "مفيش مواعيد مطلوبة."}</p></div>`
      : html`<div class="ui-card ui-guidance" data-empty>${icon("check", 22)}<strong>${en ? "No tasks waiting" : "مفيش مهام مستنياك"}</strong>
        <p>${en ? "Calls and showings you schedule with leads show here." : "المكالمات والمعاينات اللي تحددها مع الليدز هتظهر هنا."}</p>
        <div class="ui-row">${Kit.button({ href: "/app/leads/new", label: en ? "Add a lead" : "إضافة ليد" })}${canAdd ? Kit.button({ href: "/app/units/new", variant: "quiet", label: en ? "Add a unit" : "إضافة وحدة" }) : ""}</div></div>`}
  ${agenda !== "all" && shown.length && (taskPage || d.moreTasks) ? html`<nav class="row between" data-task-pages>
    ${taskPage ? html`<a href="${taskLink(taskPage - 1)}">${en ? "Previous" : "السابق"}</a>` : ""}
    ${d.moreTasks ? html`<a href="${taskLink(taskPage + 1)}">${en ? `Next · ${d.moreTasks} remaining` : `التالي · فاضل ${d.moreTasks}`}</a>` : ""}
  </nav>` : ""}
  <div class="row between agenda-links"><a class="section-link" href="/app/leads?tab=overdue_calls${scope === "team" ? "&team=members" : scope === "me" ? "&mine=1" : ""}">${en ? "Overdue calls" : "المكالمات المتأخرة"}</a><a class="section-link" href="/app/calendar">${en ? "Open calendar" : "افتح المواعيد"}</a></div>
</section>`}
${actions}
${company ? TodayCards.liveLeadsCard(liveLeads, en, csrf, scope, back) : ""}
<div class="today-overview">
${["ops", "approvals", "money", "oldUnits", "coldCalls"].filter((k) => failed.has(k)).map(sectionError)}
${TodayCards.render(d.cards || {}, en, broker.workspace?.mode === "solo")}
${d.coldCallDue?.due ? html`<a class="ui-card task" href="/app/cold-calls/${d.coldCallDue.sheetId}?calling=1" data-today-cold-due><div class="row between"><b>${icon("phone", 16)} ${en ? "Calls due now" : "مكالمات جه وقتها"}</b><span class="ui-pill info">${d.coldCallDue.due}</span></div><span class="muted">${en ? "Start calling" : "ابدأ الاتصال"}</span></a>` : ""}
${(d.coldCallCampaigns || []).length
  ? html`<section class="stack" data-today-campaigns><div class="row between"><h2>${en ? "Campaigns" : "الحملات"}</h2><a href="/app/cold-calls">${en ? "All" : "الكل"}</a></div>
  ${d.coldCallCampaigns.map((c) => html`<a class="ui-card task" href="/app/cold-calls/${c.sheetId}/results?run=${c.runId}" data-today-campaign="${c.runId}"><div class="row between"><b>${c.campaign}</b><span class="muted">${c.sheet}</span></div><span class="ui-small">${c.attempted}${c.eligible != null ? ` / ${c.eligible}` : ""} ${en ? "called" : "اتكلموا"} · ${c.newLeads} ${en ? "leads" : "ليد"} · ${c.ownersAdded} ${en ? "owners" : "مالك"} · ${c.unitsCreated} ${en ? "units" : "وحدة"}</span>${c.overdue ? html` <span class="ui-pill bad">${c.overdue} ${en ? "overdue" : "متأخرة"}</span>` : ""}${c.stalled ? html` <span class="ui-pill bad">${en ? "Stalled" : "واقفة"}</span>` : ""}</a>`)}</section>`
  : ""}
${(d.coldCallCallbacks || []).length
  ? html`<section class="stack" data-today-cold-callbacks><div class="row between"><h2>${en ? "Cold call callbacks" : "معاودة اتصال (قوائم المكالمات)"}</h2><a href="/app/cold-calls">${en ? "All" : "الكل"}</a></div>
  ${(d.coldCallCallbacks || []).slice(0, 5).map((c) => html`<article class="ui-card task" data-cold-callback="${c.id}"><div class="row between"><a class="grow" href="/app/cold-calls/${c.sheetId}"><b>${c.name || c.sheetTitle}</b><span class="muted">${c.callbackAt ? `${new Date(c.callbackAt).toDateString() === now.toDateString() ? "" : `${fmtDay(c.callbackAt, en)} · `}${fmtTime(c.callbackAt, en)}` : ""}</span></a><span class="ui-pill ${c.overdue ? "bad" : "info"}">${c.overdue ? (en ? "Late" : "متأخرة") : (en ? "Call back" : "اتصال")}</span></div><div class="row actions">${c.phone ? Kit.button({ href: `tel:+${c.phone}`, icon: "phone", label: en ? "Call" : "اتصال", cls: "call" }) : ""}${Kit.button({ href: `/app/cold-calls/${c.sheetId}`, variant: "quiet", icon: "back", label: en ? "Open" : "افتح", attrs: { "aria-label": en ? "Open" : "افتح" } })}</div></article>`)}</section>`
  : ""}
${entry && failed.has("leases") ? sectionError("leases") : ""}
${entry
  ? html`<section class="stack" data-today-leases><div class="row between"><h2>${(d.leases || []).length ? (en ? "Leases ending soon" : "عقود قربت تخلص") : (en ? "Leases" : "عقود الإيجار")}</h2><a href="/app/leases">${en ? "All" : "الكل"}</a></div>
  ${(d.leases || []).slice(0, 5).map((z) => html`<a class="ui-card task" href="/app/units/${encodeURIComponent(z.code)}#lease" data-lease-soon="${z.code}"><div class="row between"><span><b>${z.code}</b> <span class="muted">${z.tenant || ""}</span></span><span class="ui-pill ${z.daysLeft <= 60 ? "bad" : "info"}">${z.daysLeft < 0 ? (en ? "Ended" : "خلص") : en ? `${z.daysLeft} days` : `${z.daysLeft} يوم`}</span></div></a>`)}
  ${unassignedLeases ? kit.button({ href: "/app/leases?unassigned=1", variant: "quiet", label: `${en ? "Unassigned" : "من غير مسؤول"} (${unassignedLeases})` }) : ""}</section>`
  : ""}
</div>
</div>
${performanceSection}
${stepsFirst ? "" : firstStepsCard(steps, en ? "en" : "ar", { sample: broker.sample_ready })}
${Dash.isManager(broker)
  ? html`<div class="row shortcuts">${Kit.button({ href: "/app/dashboard", label: broker.workspace?.mode === "team" ? (en ? "Team dashboard" : "ملخص الفريق") : en ? "Agency dashboard" : "ملخص الشركة", variant: "quiet", icon: "chart" })}${Dash.isOwner(broker) ? html`${Kit.button({ href: "/app/owner", label: en ? "App tracking" : "متابعة التطبيق", variant: "quiet", icon: "tools" })}` : ""}</div>`
  : ""}`;
}

module.exports = { register };
