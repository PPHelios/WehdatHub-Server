// web/routes/owners.js — Unit owner profiles (services/unitOwners.js): the list, one profile with its units and history,
// manager edits, and a manager moving a unit to another owner (a profile, a lead who bought it, or a new person).
"use strict";

const Kit = require("../views/kit");
const { workspaceSearch } = require("../views/ui");

const Owners = require("../../services/unitOwners");
const { switchField } = require("../views/switches");
const Store = require("../../lib/listingStore");
const Phone = require("../../domain/phone");
const { isManager, isAgencyOwner, isDataEntry } = require("../../lib/authz");
const Portfolio = require("../../services/privatePortfolio");
const Vis = require("../../lib/visibility");
const { html, raw, phoneLtr, phoneOrText } = require("../html");
const { icon } = require("../icons");

const { L } = require("../../lib/copy");
const { phoneField } = require("../views/phoneHelp");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const stamp = (d, lang) => new Date(d).toLocaleString(lang === "en" ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const PAGE = 50;
const unitStatus = (status, lang) => ({
  active: L(lang, "نشطة", "Active"),
  sold: L(lang, "مباعة", "Sold"),
  rented: L(lang, "مؤجرة", "Rented"),
  archived: L(lang, "مؤرشفة", "Archived")
})[status] || status;

const contactLabels = (lang) => ({
  answered: L(lang, "اتصلت ورد", "Called: answered"),
  no_answer: L(lang, "اتصلت ومردش", "Called: no answer"),
  whatsapp: L(lang, "واتساب", "WhatsApp"),
  meeting: L(lang, "مقابلة", "Meeting"),
  follow_up: L(lang, "متابعة بعدين", "Follow up later")
});

const eventLine = (e, lang) => {
  const d = e.data || {};
  switch (e.kind) {
    case "created":
      return L(lang, "اتسجل", "Added");
    case "edited":
      if (d.name) return html`${L(lang, "الاسم:", "Name:")} ${phoneOrText(d.name)}`;
      // Old and new numbers are only sent to those who may see them.
      return d.phone_to
        ? html`${L(lang, "الموبايل اتغير:", "Phone changed:")} <bdi dir="ltr">${d.phone_from ? `+${d.phone_from} → ` : ""}+${d.phone_to}</bdi>`
        : L(lang, "الموبايل اتغير", "Phone changed");
    case "note":
      return `${d.text || L(lang, "(اتمسحت الملاحظة)", "(note cleared)")}`;
    case "flag":
      return `${d.to || L(lang, "(اتشال التنبيه)", "(alert cleared)")}`;
    case "unit_linked":
      return L(lang, `وحدة اتربطت: ${d.code}`, `Unit linked: ${d.code}`);
    case "unit_moved_in":
      return L(lang, `وحدة اتنقلت له: ${d.code}`, `Unit moved to them: ${d.code}`);
    case "unit_moved_out":
      return L(lang, `وحدة اتنقلت منه: ${d.code}`, `Unit moved away: ${d.code}`);
    case "contact":
      return `${contactLabels(lang)[d.type] || d.type}${d.note ? `: ${d.note}` : ""}`;
    case "phone_requested":
      return L(lang, "طلب تغيير الموبايل", "Phone change requested");
    case "phone_rejected":
      return L(lang, "اترفض تغيير الموبايل", "Phone change rejected");
    default:
      return e.kind;
  }
};

/** The block on a unit page: its owner (linked) and, for managers, the form that moves the unit to another owner. */
async function unitOwnerBlock(pool, viewer, listing, lang, csrf) {
  const owner = listing.owner_id ? await Owners.getFor(pool, viewer, listing.owner_id) : null;
  const move = isManager(viewer)
    ? html`<details class="unit-owner-move"><summary>${L(lang, "غيّر المالك", "Change owner")}</summary>
  <form method="post" action="/app/units/${encodeURIComponent(listing.code)}/owner" class="stack" data-owner-move><input type="hidden" name="_csrf" value="${csrf}">
    <label>${L(lang, "كود الليد اللي اشتراها (L-0042)", "Lead who bought it (L-0042)")}<input name="lead" dir="ltr" placeholder="L-0042"></label>
    <p class="muted ui-small">${L(lang, "أو مالك جديد:", "or a new owner:")}</p>
    <label>${L(lang, "الاسم", "Name")}<input name="name" dir="auto" maxlength="120"></label>
    ${phoneField(lang, { name: "phone", label: L(lang, "الموبايل", "Mobile") })}
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "انقل", "Move") })}
  </form></details>`
    : "";
  const profile = owner ? html`<a data-unit-owner href="/app/owners/${owner.id}">${phoneOrText(owner.name) || L(lang, "بدون اسم", "No name")}</a>` : "";
  return { profile, move };
}

function register(web, { pool, page }) {
  web.get("/owners", async (req, res) => {
    const { broker } = req.session;
    const lang = langOf(req);
    if (isDataEntry(broker) && !(await Owners.dataEntryOwnersOn(pool, broker.agency_id))) return res.redirect(303, "/app/units");
    const n = Math.max(0, parseInt(req.query.page, 10) || 0);
    const q = String(req.query.q || "").slice(0, 80);
    const onlyPrivate = req.query.private === "1" && isAgencyOwner(broker);
    const coldCallUnitless = req.query.cold_call_unitless === "1";
    const canAdd = await require("../../services/unitRights").mayWrite(pool, broker);
    const list = await Owners.listFor(pool, broker, { q, limit: PAGE, offset: n * PAGE, onlyPrivate, coldCallUnitless });
    // The list shows only the last digits of each phone: a number counts toward the daily cap when it is opened (the owner's page).
    const pendingCount = isDataEntry(broker) || isManager(broker) || isAgencyOwner(broker) ? (await Owners.pendingFor(pool, broker)).length : 0;
    const link = (overrides) => {
      const params = new URLSearchParams();
      const values = { q, private: onlyPrivate ? "1" : "", cold_call_unitless: coldCallUnitless ? "1" : "", ...overrides };
      for (const [key, value] of Object.entries(values)) if (value) params.set(key, value);
      return params.size ? `/app/owners?${params}` : "/app/owners";
    };
    return page(req, res, {
      title: L(lang, "المُلّاك", "Owners"),
      nav: "units",
      body: html`<div class="owners-workspace">
<header class="workspace-list-header row between">
  ${Kit.pageHeading({ title: L(lang, "المُلّاك", "Owners"), back: { href: "/app/", label: L(lang, "الرئيسية", "Home") } })}
  ${pendingCount ? Kit.button({ href: "/app/owners/requests", label: html`${L(lang, "طلبات الأسماء", "Name requests")} (${pendingCount})`, variant: "quiet", size: "sm" }) : ""}
</header>
<div class="owner-toolbar">
  <form method="get" action="/app/owners" class="workspace-filterbar">
    ${onlyPrivate ? html`<input type="hidden" name="private" value="1">` : ""}
    ${coldCallUnitless ? html`<input type="hidden" name="cold_call_unitless" value="1">` : ""}
    ${workspaceSearch({ id: "owner-q", action: "/app/owners", lang, value: q, label: L(lang, "بحث عن مالك", "Search owners"), placeholder: L(lang, "اسم، كود أو آخر ٤ أرقام", "Name, code or last 4 digits") })}
  </form>
  <nav class="row owner-filters" aria-label="${L(lang, "فلاتر المُلّاك", "Owner filters")}">
    <a class="ui-chip" href="${link({ cold_call_unitless: coldCallUnitless ? "" : "1" })}"${coldCallUnitless ? raw(' aria-pressed="true"') : ""}>${L(lang, "من قوائم المكالمات · بدون وحدة", "From Cold Calls · No unit yet")}</a>
    ${isAgencyOwner(broker) ? html`<a class="ui-chip" href="${link({ private: onlyPrivate ? "" : "1" })}"${onlyPrivate ? raw(' aria-pressed="true"') : ""}>${icon("star", 16)} ${L(lang, "VIP", "VIP")}</a>` : ""}
  </nav>
</div>
${list.rows.length
  ? html`<ul class="ui-cards" data-owners>${list.rows.map((o) => {
      const name = phoneOrText(o.name) || L(lang, "بدون اسم", "No name");
      const masked = (o.phones || []).map((p) => Phone.maskPhone(p)).join(" · ");
      return html`<li class="ui-card ui-entity" data-owner="${o.id}">
  <a class="owner-identity" href="/app/owners/${o.id}"><span><b>${name}</b>${o.code ? html`<small><bdi dir="ltr">${o.code}</bdi></small>` : ""}</span>${o.is_private ? Kit.tag({ text: "VIP", tone: "info", icon: "star" }) : ""}</a>
  <div class="ui-facts owner-facts"><span>${icon("units", 16)} <b>${o.unit_count}</b> ${L(lang, "وحدة", Number(o.unit_count) === 1 ? "unit" : "units")}</span>${masked ? html`<span dir="ltr">${phoneLtr(masked)}</span>` : ""}</div>
  ${o.flag ? html`<p class="ui-pill warn">${icon("warn", 16)} ${o.flag}</p>` : ""}
  ${canAdd && (o.pending_rows?.length || o.unit_count === 0) ? html`<div class="ui-entity-acts">${o.pending_rows?.length ? o.pending_rows.map((p) => Kit.button({ href: `/app/units/new?ccRow=${p.rowId}&ccNotes=1`, size: "sm", icon: "home", label: `${L(lang, "إضافة وحدة", "Create unit")} · ${p.sheetTitle}`, data: { "cc-pending": p.rowId } })) : Kit.button({ href: `/app/units/new?ownerId=${o.id}`, size: "sm", icon: "home", label: L(lang, "إضافة وحدة", "Create unit") })}</div>` : ""}
</li>`;
    })}</ul>`
  : html`<p class="muted">${q || coldCallUnitless || onlyPrivate ? L(lang, "مفيش مُلّاك بالشروط دي.", "No matching owners.") : !canAdd ? L(lang, "مفيش مُلّاك لسه. اطلب من المسؤول يضيف بيانات المالك للوحدة.", "No owners yet. Ask a manager to add the owner’s details to a unit.") : L(lang, "مفيش مُلّاك لسه. المالك بيتضاف لما تضيف وحدة وتكتب رقمه.", "No owners yet. An owner is added when you add a unit and enter their phone.")} ${n ? html`<a href="${link({})}">${L(lang, "أول صفحة", "First page")}</a>` : q || coldCallUnitless || onlyPrivate ? html`<a href="/app/owners">${L(lang, "مسح الفلاتر", "Clear filters")}</a>` : !canAdd ? html`<a href="/app/units">${L(lang, "عرض الوحدات", "Browse units")}</a>` : html`<a href="/app/units/new">${L(lang, "ضيف وحدة", "Add a unit")}</a>`}</p>`}
${n > 0 || list.more ? html`<div class="row">${n > 0 ? html`${Kit.button({ href: `${link({ page: n - 1 })}`, label: L(lang, "الأحدث", "Newer"), variant: "quiet", size: "sm" })}` : ""} ${list.more ? html`${Kit.button({ href: `${link({ page: n + 1 })}`, label: L(lang, "الأقدم", "Older"), variant: "quiet", size: "sm" })}` : ""}</div>` : ""}
</div>`
    });
  });

  // The agency owner's switch for data entry (owners on, VIP still hidden).
  web.post("/owners/data-entry", async (req, res, next) => {
    const { broker } = req.session;
    if (!isAgencyOwner(broker)) return next();
    await Owners.setDataEntryOwners(pool, broker, [].concat(req.body.on || []).includes("1"));
    if (req.body.return === "settings") return res.redirect(303, "/app/settings?saved=1#data-entry-owners");
    return res.redirect(303, "/app/owners");
  });

  // Owner name suggestions while typing (name, code or phone; phones only for those who may see them).
  web.get("/owners/suggest", async (req, res) => {
    const q = String(req.query.q || "").slice(0, 80);
    if (q.trim().length < 2) return res.json([]);
    return res.json(await Owners.suggest(pool, req.session.broker, q));
  });

  // Name-change requests waiting for the people allowed to decide them.
  web.get("/owners/requests", async (req, res) => {
    const lang = langOf(req);
    const rows = await Owners.pendingFor(pool, req.session.broker);
    return page(req, res, {
      title: L(lang, "طلبات تعديل الأسماء", "Name requests"),
      nav: "units",
      body: html`${Kit.pageHeading({ title: L(lang, "طلبات تعديل الأسماء", "Name requests"), back: { href: "/app/owners", label: L(lang, "المُلّاك", "Owners") } })}
${rows.length ? html`<ul class="stack" data-owner-requests>${rows.map((r) => html`<li class="ui-card" data-request="${r.id}"><b>${r.code}</b> · ${r.old_value || "—"} ${L(lang, "←", "→")} <b>${r.new_value}</b> <span class="muted ui-small">${r.requested_by_name || ""} · ${stamp(r.created_at, lang)}</span>
<form method="post" action="/app/owners/requests/${r.id}" class="row"><input type="hidden" name="_csrf" value="${req.session.csrf}">${Kit.button({ type: "submit", name: "decision", value: "approve", label: L(lang, "موافقة", "Approve") })}${Kit.button({ type: "submit", variant: "quiet", name: "decision", value: "reject", label: L(lang, "رفض", "Reject") })}</form></li>`)}</ul>` : html`<p class="muted">${L(lang, "مفيش طلبات.", "No requests.")}</p>`}`
    });
  });

  web.post("/owners/requests/:id", async (req, res, next) => {
    const r = await Owners.decideRequest(pool, req.session.broker, req.params.id, req.body.decision === "approve");
    if (r.error === "forbidden") return res.status(403).send(L(langOf(req), "مش مسموحلك.", "Not allowed."));
    if (r.error === "duplicate") return res.status(409).type("text").send(L(langOf(req), "الرقم ده بقى متسجل على مالك تاني. ارفض الطلب.", "This number now belongs to another owner. Reject the request."));
    if (r.error) return next();
    return res.redirect(303, "/app/owners/requests");
  });

  web.get("/owners/:id", async (req, res, next) => {
    const { broker } = req.session;
    const lang = langOf(req);
    if (isDataEntry(broker) && !(await Owners.dataEntryOwnersOn(pool, broker.agency_id))) return res.redirect(303, "/app/units");
    const owner = await Owners.getFor(pool, broker, req.params.id);
    if (!owner) return next();
    if ((owner.phones || []).length) {
      const cap = await require("../../lib/readCaps").takeOwnerPhones(pool, broker, 1, { channel: "web", ref: owner.code || null, once: owner.id });
      if (!cap.allowed) return res.set("Retry-After", String(cap.retryAfterSec)).status(429).type("text/plain").send(L(lang, "وصلت للحد اليومي لعرض أرقام الملّاك. جرّب بكرة.", "You have reached today's limit for viewing owner numbers. Try again tomorrow."));
    }
    const manager = isManager(broker);
    const lead = await Owners.leadFor(pool, broker, owner);
    const events = await Owners.history(pool, broker, owner.id);
    // The brokers who linked or moved a unit to this owner, in the order they first did.
    const handledBy = [...new Set(events.filter((e) => ["created", "unit_linked", "unit_moved_in"].includes(e.kind) && e.broker_name).reverse().map((e) => e.broker_name))];
    return page(req, res, {
      title: owner.name || L(lang, "مالك", "Owner"),
      nav: "units",
      body: html`<article class="owner-card" data-owner-profile="${owner.id}">
  ${req.query.saved ? Kit.notice({ tone: "ok", text: L(lang, "اتحفظ", "Saved") }) : ""}
  ${req.query.requested ? Kit.notice({ tone: "ok", text: L(lang, "طلب التعديل اتبعت للموافقة", "Change sent for approval") }) : ""}
  <div class="owner-profile-grid">
    <header class="ui-card owner-summary">
      <div class="owner-identity"><div>${Kit.pageHeading({ title: phoneOrText(owner.name) || L(lang, "بدون اسم", "No name"), back: { href: "/app/owners", label: L(lang, "المُلّاك", "Owners") } })}${owner.code ? html`<small><bdi dir="ltr">${owner.code}</bdi></small>` : ""}</div>${owner.is_private ? Kit.tag({ text: "VIP", icon: "star", tone: "info" }) : ""}</div>
      ${owner.phones?.length ? html`<div class="contact-chips">${owner.phones.map((p) => Kit.button({ href: Phone.telUrl(`+${p}`), variant: "quiet", icon: "phone", cls: "phone", label: phoneLtr(Phone.displayPhone(`+${p}`)), attrs: { dir: "ltr" } }))}</div>` : ""}
      ${owner.flag ? Kit.notice({ tone: "warn", text: owner.flag }) : ""}
      ${owner.notes ? html`<p class="owner-notes">${owner.notes}</p>` : ""}
      ${lead && !isDataEntry(broker) ? html`<p data-owner-lead>${icon("link", 14)} ${L(lang, "هو كمان ليد", "Also a lead")}: <a href="/app/leads/L-${String(lead.ref).padStart(4, "0")}"><bdi dir="ltr">L-${String(lead.ref).padStart(4, "0")}</bdi></a></p>` : ""}
      ${!lead && !isDataEntry(broker) && (owner.phones || []).length ? html`<p><a href="/app/leads/new?owner=${owner.id}" data-owner-create-lead>${L(lang, "اعمله ليد", "Create lead")}</a></p>` : ""}
    </header>
    <section class="ui-card owner-units-panel">
      <h2>${L(lang, "وحداته", "Units")} <span class="ui-pill">${owner.units.length}</span></h2>
      <p data-owner-summary>${["active", "sold", "rented"].map((s) => `${unitStatus(s, lang)}: ${owner.units.filter((u) => u.status === s).length}`).join(" · ")}</p>
      ${!owner.is_private || isAgencyOwner(broker) ? html`<p><a href="/app/units/new?ownerId=${owner.id}" data-owner-add-unit>${L(lang, "ضيف وحدة", "Add unit")}</a></p>` : ""}
      <ul data-owner-units>${owner.units.map((u) => html`<li><a class="owner-unit-link" href="/app/units/${encodeURIComponent(u.code)}">
        <span>${u.compound ? html`<strong>${u.compound}</strong><small><bdi dir="ltr">${u.code}</bdi></small>` : html`<strong><bdi dir="ltr">${u.code}</bdi></strong>`}</span>
        <span class="ui-pill">${unitStatus(u.status, lang)}${u.is_private ? html` <span aria-label="${L(lang, "وحدة خاصة", "Private unit")}">${icon("lock", 14)}</span>` : ""}</span>
      </a></li>`)}</ul>
      ${owner.units.length ? "" : html`<p class="muted">${L(lang, "مفيش وحدات مرتبطة لسه.", "No linked units yet.")}</p>`}
    </section>
  </div>
  ${isAgencyOwner(broker) && owner.is_private ? html`<form method="post" action="/app/owners/${owner.id}/portfolio" class="row" data-portfolio><input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="value" value="0">${Kit.button({ type: "submit", variant: "quiet", icon: "star", label: L(lang, "شيل الـ VIP", "Remove VIP") })}</form>` : ""}
  ${isAgencyOwner(broker) && !owner.is_private ? html`<form method="post" action="/app/owners/${owner.id}/portfolio" class="stack" data-portfolio><input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="value" value="1">
    <p class="muted ui-small">${L(lang, "الـ VIP بيخفي المالك وبياناته من كل حد غيرك. اختار الوحدات اللي تتخفي كمان:", "VIP hides the owner and their details from everyone but you. Choose which of their units to hide too:")}</p>
    ${owner.units.map((u) => html`<label class="row"><input type="checkbox" name="units" value="${u.code}" checked> ${u.code}${u.is_private ? html` ${icon("lock", 14)}` : ""}</label>`)}
    ${Kit.button({ type: "submit", variant: "quiet", icon: "star", label: L(lang, "خليه VIP", "Make VIP") })}</form>` : ""}
  ${owner.last_contacted_at ? html`<p data-owner-last-contact>${L(lang, "آخر تواصل", "Last contacted")}: ${stamp(owner.last_contacted_at, lang)}</p>` : ""}
  ${owner.canEdit ? html`<details class="acc"><summary>${L(lang, "سجّل تواصل", "Log contact")}</summary><div class="acc-body"><form method="post" action="/app/owners/${owner.id}/contact" class="stack" data-owner-contact><input type="hidden" name="_csrf" value="${req.session.csrf}">
    <label>${L(lang, "النتيجة", "Result")}<select name="type">${Object.entries(contactLabels(lang)).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select></label>
    <label>${L(lang, "ملاحظة (اختياري)", "Note (optional)")}<input name="note" dir="auto" maxlength="500"></label>
    ${Kit.button({ label: L(lang, "حفظ", "Save") })}</form></div></details>` : ""}
  ${owner.canEdit
    ? html`<details class="acc"><summary>${L(lang, "تعديل", "Edit")}</summary><div class="acc-body">
  <form method="post" action="/app/owners/${owner.id}" class="stack" data-owner-edit><input type="hidden" name="_csrf" value="${req.session.csrf}">
    <label>${L(lang, "الاسم", "Name")}<input name="name" dir="auto" maxlength="120" value="${owner.name || ""}"></label>
    ${phoneField(lang, { name: "phone", label: L(lang, "الموبايل", "Phone"), value: (owner.phones || [])[0] })}
    <p class="muted ui-small">${L(lang, "التنبيه: سطر واحد بيظهر في القايمة وفوق في صفحة المالك (مثلاً: «بيرد بعد يومين»). الملاحظات: تفاصيل أطول، بتظهر في صفحة المالك تحت التنبيه، ومش بتظهر في القايمة.", "Alert: one line that shows in the owners list and at the top of the owner's page (for example: 'answers slowly'). Notes: longer details, shown on the owner's page below the alert but not in the list.")}</p>
    <label>${L(lang, "تنبيه (سطر واحد)", "Alert (one line)")}<input name="flag" maxlength="200" value="${owner.flag || ""}"></label>
    <label>${L(lang, "ملاحظات (تفاصيل أطول)", "Notes (longer details)")}<textarea name="notes" rows="3" maxlength="2000">${owner.notes || ""}</textarea></label>
    ${Kit.button({ type: "submit", label: L(lang, "حفظ", "Save") })}
  </form>
  ${manager ? html`<form method="post" action="/app/owners/${owner.id}/delete" data-confirm="${L(lang, "متأكد؟ الوحدات هتفضل من غير مالك.", "Sure? The units stay, without an owner.")}"><input type="hidden" name="_csrf" value="${req.session.csrf}">${Kit.button({ type: "submit", variant: "quiet", danger: true, icon: "trash", label: L(lang, "امسح", "Delete") })}</form>` : ""}</div></details>`
    : ""}
  <details class="acc"><summary>${L(lang, "السجل", "History")}</summary><div class="acc-body">
  ${handledBy.length ? html`<p data-owner-handled>${icon("deal", 16)} ${L(lang, "اتعامل معاه", "Handled by")}: ${handledBy.join(" · ")}</p>` : ""}
  <ul data-owner-history>${events.map((e) => html`<li>${stamp(e.created_at, lang)} ${eventLine(e, lang)}${e.broker_name ? ` · ${e.broker_name}` : ""}</li>`)}</ul>
  </div></details>
</article>`
    });
  });

  web.post("/owners/:id", async (req, res, next) => {
    const r = await Owners.edit(pool, req.session.broker, req.params.id, req.body);
    const lang = langOf(req);
    if (r.error === "forbidden") return res.status(403).send(L(lang, "مش مسموحلك تعدّل ده.", "You cannot edit this owner."));
    if (r.error === "duplicate" && !r.existingId) return res.status(409).type("text").send(L(lang, "الرقم ده متسجل قبل كده. كلّم مديرك.", "This number is already registered. Contact your manager."));
    if (r.error === "duplicate") return res.status(409).type("html").send(String(html`<p>${L(lang, "الموبايل ده موجود على مالك تاني:", "This phone already belongs to another owner:")} <a href="/app/owners/${r.existingId}">${phoneOrText(r.existingName) || L(lang, "بدون اسم", "No name")}</a></p>`));
    if (r.error === "bad_phone") return res.status(422).type("text").send(L(lang, "الموبايل مش صح.", "The phone is not valid."));
    if (r.error) return next();
    return res.redirect(303, `/app/owners/${req.params.id}?${r.name_requested ? "requested=1" : "saved=1"}`);
  });

  web.post("/owners/:id/contact", async (req, res, next) => {
    const r = await Owners.logContact(pool, req.session.broker, req.params.id, req.body);
    if (r.error === "forbidden") return res.status(403).send(L(langOf(req), "مش مسموحلك.", "Not allowed."));
    if (r.error) return next();
    return res.redirect(303, `/app/owners/${req.params.id}?saved=1`);
  });

  // The agency owner marks a profile private or public again.
  // Making a profile VIP also hides the owner's name and phone on every unit, and the units ticked on the form (the owner's
  // own units; the others stay as they are). Removing VIP puts those details back on the units.
  web.post("/owners/:id/portfolio", async (req, res, next) => {
    const { broker } = req.session;
    if (!isAgencyOwner(broker)) return next();
    const makePrivate = req.body.value === "1";
    const r = await Portfolio.setPrivate(pool, broker, "owner", req.params.id, makePrivate);
    if (r.error) return next();
    if (makePrivate) {
      const ticked = [].concat(req.body.units || []).map(String);
      const owned = (await pool.query(`SELECT id, code FROM listings WHERE owner_id = $1 AND agency_id = $2 AND ${Vis.units("listings")}`, [req.params.id, broker.agency_id])).rows;
      for (const u of owned.filter((x) => ticked.includes(x.code))) await Portfolio.setPrivate(pool, broker, "unit", u.id, true);
      await Owners.hideOwnerDetails(pool, broker.agency_id, req.params.id);
    } else {
      await Owners.restoreOwnerDetails(pool, broker.agency_id, req.params.id);
    }
    return res.redirect(303, `/app/owners/${req.params.id}`);
  });

  web.post("/owners/:id/delete", async (req, res, next) => {
    const r = await Owners.remove(pool, req.session.broker, req.params.id);
    if (r.error === "forbidden") return res.status(403).send(L(langOf(req), "للمديرين بس.", "Managers only."));
    if (r.error) return next();
    return res.redirect(303, "/app/owners");
  });

  // A manager moves a unit to another owner: a lead who bought it, or a new person.
  web.post("/units/:code/owner", async (req, res, next) => {
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing) return next();
    const r = await Owners.reassign(pool, broker, listing, { leadRef: String(req.body.lead || "").trim() || null, name: req.body.name, phone: req.body.phone });
    if (r.error === "forbidden") return res.status(403).send(L(langOf(req), "للمديرين بس.", "Managers only."));
    const lang = langOf(req);
    if (r.error) {
      const why = { lead: L(lang, "الليد مش موجود أو من غير موبايل.", "Lead not found or it has no mobile."), phone: L(lang, "اكتب موبايل صحيح.", "Enter a valid mobile."), same: L(lang, "ده هو المالك الحالي.", "That is already the owner."), not_found: L(lang, "مش موجود.", "Not found.") }[r.error] || r.error;
      return res.status(422).send(why);
    }
    return res.redirect(303, `/app/units/${encodeURIComponent(listing.code)}`);
  });
}

/** Settings → Agency → Permissions (agency owner): whether data entry sees and edits owners. VIP owners stay hidden either way. */
function dataEntryOwnersSection(on, lang, csrf) {
  return html`<section class="ui-card stack" id="data-entry-owners">
  <h2>${L(lang, "المُلّاك لمدخل البيانات", "Owners for data entry")}</h2>
  <form method="post" action="/app/owners/data-entry" class="stack"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="return" value="settings">
    ${switchField({ name: "on", value: "1", send0: true, on, lang, label: L(lang, "مدخل البيانات يشوف ويعدّل المُلّاك", "Allow data entry to see and edit owners"), sentence: L(lang, "لو فعّلت الاختيار ده، مدخل البيانات هيقدر يشوف ويعدّل أرقام وبيانات المُلّاك. المُلّاك اللي إنت بتعلّمهم كـ VIP (مُلّاك خاصين/سريين) بيفضلوا مخفيين عنه دايماً.", "If enabled, data entry can view and edit owner phone numbers and details. VIP owners (private owners you mark as confidential) always stay hidden.") })}
    ${Kit.button({ type: "submit", size: "sm", label: L(lang, "حفظ", "Save") })}
  </form>
</section>`;
}

module.exports = { register, unitOwnerBlock, dataEntryOwnersSection };
