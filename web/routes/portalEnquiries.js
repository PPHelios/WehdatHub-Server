// web/routes/portalEnquiries.js — "Portal enquiries", a tab of Leads (/app/leads?tab=portal): managers and the owner. Each enquiry from
// Bayut, Dubizzle or Nawy: link to the unit (once per listing number), add the phone, assign a broker (becomes a lead).
// The owner can mute the alerts for himself only; managers always hear. Brokers never see it. The old address
// /app/portal-enquiries redirects to the tab; the forms still post here and come back to it.
"use strict";

const Authz = require("../../lib/authz");
const Enquiries = require("../../services/portalEnquiries");
const Phone = require("../../domain/phone");
const { html } = require("../html");

const { emptyState } = require("../views/empty");
const { L } = require("../../lib/copy");
const { phoneField } = require("../views/phoneHelp");
const { icon } = require("../icons");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const NOTICES = {
  saved: ["✅ اتحفظ.", "✅ Saved."],
  linked: ["✅ الاستفسار اتربط بالوحدة.", "✅ The enquiry is linked to the unit."],
  assigned: ["✅ اتحول لليد.", "✅ Now a lead."],
  colleague: ["✅ الرقم ده لليد عند زميل: اتسجل الاستفسار عنده ومفيش تفاصيل ظاهرة.", "✅ The phone belongs to a colleague's lead: the enquiry was noted there, no details shown."],
  merged: ["✅ الرقم كان لليد موجود: اتضاف لليد، والبروكر بتاعه لسه معاه.", "✅ The phone was already a lead: merged into it, and its broker stays."],
  repeat: ["ℹ️ الاستفسار ده اتسجل قبل كده (آخر يوم). مش هيتسجل تاني.", "ℹ️ This enquiry was already kept in the last day. It was not kept twice."],
  error: ["❌ حصلت مشكلة. اتأكد من البيانات وحاول تاني.", "❌ Something went wrong. Check the details and try again."]
};
const ERRORS = {
  no_rotation_broker: ["مفيش بروكر متاح للتوزيع بالدور دلوقتي.", "No broker is available for round-robin assignment."],
  not_enquiry: ["الرسالة دي مش رسالة استفسار من بوابة (Bayut أو Dubizzle أو Nawy).", "That is not a portal enquiry message (Bayut, Dubizzle or Nawy)."],
  phone_invalid: ["الرقم مش مظبوط.", "The phone number isn't valid."],
  already_assigned: ["الاستفسار ده اتحول قبل كده.", "This enquiry was already assigned."],
  erased_before: ["الرقم ده اتمسح قبل كده بطلب الليد.", "This number was erased at the client's request."],
  unit_not_found: ["الكود ده مش موجود عندك.", "No unit with that code."],
  already_linked: ["رقم الإعلان ده متربط بوحدة تانية.", "That listing number is already linked to another unit."],
  unit_changed: ["الوحدة اتعدلت وإنت بتربط. جرب تاني.", "The unit changed while you were linking. Try again."],
  no_listing_number: ["الرابط ده مفيهوش رقم إعلان.", "This link has no listing number."],
  assignee: ["البروكر ده مش متاح دلوقتي.", "That broker isn't available."],
  assignee_away: ["البروكر ده في إجازة.", "That broker is away."]
};

const when = (d, lang) => (d ? new Date(d).toLocaleString(lang === "en" ? "en-GB" : "ar-EG", { timeZone: "Africa/Cairo", dateStyle: "short", timeStyle: "short" }) : "");

/** The paste box: the portal's message from WhatsApp; the phone and broker are optional here (they can be added in the list). */
function pasteBox(brokers, lang) {
  return html`<form method="post" action="/app/portal-enquiries/paste" class="ui-card ui-form-page ui-compact-form portal-form" data-portal-paste>
  <label for="portal-msg" class="portal-msg">${L(lang, "الزق رسالة البوابة هنا", "Paste the portal message here")}</label>
  <textarea class="portal-msg" id="portal-msg" name="message" rows="5" maxlength="4000" required placeholder="${L(lang, "انسخ رسالة الاستفسار من واتساب وحطّها هنا", "Paste the enquiry message you got on WhatsApp")}"></textarea>
  ${phoneField(lang, { name: "phone", label: L(lang, "رقم الليد (اختياري)", "Client phone (optional)") })}
  <label>${L(lang, "البروكر (اختياري)", "Broker (optional)")}<select name="broker_id">
    <option value="">${L(lang, "اختار بعدين", "Choose later")}</option>
    <option value="round_robin">${L(lang, "وزّع بالدور", "Assign by round robin")}</option>
    ${brokers.map((b) => html`<option value="${b.id}">${b.name}</option>`)}
  </select></label>
  <button type="submit" class="ui-btn portal-go">${icon("inbox", 16)} ${L(lang, "اقرأ الرسالة", "Read message")}</button>
</form>`;
}

function enquiryRow(e, brokers, lang) {
  const linked = e.unit_code
    ? html`<span class="ui-chip">${icon("home", 14)} <bdi dir="ltr">${e.unit_code}</bdi></span>`
    : e.listing_no
      ? html`<form method="post" action="/app/portal-enquiries/${e.id}/link" class="ui-compact-form portal-link"><input name="unit_code" dir="ltr" size="10" placeholder="NH-V12" aria-label="${L(lang, "كود الوحدة", "Unit code")}"><button type="submit" class="ui-btn quiet sm">${L(lang, "ربط", "Link")}</button></form>`
      : html`<span class="ui-muted">—</span>`;
  const action =
    e.status === "assigned"
      ? html`<p class="portal-done">${icon("check", 15)} ${e.lead_ref ? html`<bdi dir="ltr">L-${String(e.lead_ref).padStart(4, "0")}</bdi> ·` : ""} ${e.assignee_name || ""}${e.merged ? html` <span class="ui-muted">(${L(lang, "اتضاف لليد موجود", "merged into a lead")})</span>` : ""}</p>`
      : html`<form method="post" action="/app/portal-enquiries/${e.id}/assign" class="ui-compact-form portal-assign">
          ${phoneField(lang, { name: "phone", label: L(lang, "الرقم", "Phone"), required: true, hideLabel: true })}
          <select name="broker_id" required aria-label="${L(lang, "البروكر", "Broker")}">
            <option value="">${L(lang, "اختار بروكر", "Choose a broker")}</option>
            <option value="round_robin">${L(lang, "وزّع بالدور", "Assign by round robin")}</option>
    ${brokers.map((b) => html`<option value="${b.id}">${b.name}</option>`)}
          </select>
          <button type="submit" class="ui-btn sm">${L(lang, "أضف وحوّل", "Add and assign")}</button>
        </form>`;
  return html`<li class="ui-card portal-card" data-enquiry="${e.id}">
    <p class="portal-head"><strong>${e.client_name || "—"}</strong> <span class="uc-pill tone-neutral">${e.portal}</span> <span class="ui-muted" dir="ltr">${when(e.created_at, lang)}</span></p>
    <div class="ui-row portal-unit"><a class="ui-btn quiet sm" href="${e.link}" target="_blank" rel="noopener noreferrer">${icon("link", 15)} ${L(lang, "الإعلان", "Listing")}</a> <span class="ui-muted" dir="ltr">${e.listing_no || ""}</span> ${linked}</div>
    ${action}</li>`;
}

/** The tab's content (inside the Leads page): the intro, the owner's mute and the table. */
function enquiriesPanel({ rows, brokers, lang, owner, alertsOn, notice }) {
  return html`<div class="ui-form-col">${notice || ""}
<p class="ui-muted portal-intro">${L(lang, "استفسارات Bayut وDubizzle وNawy. الاسم والرابط بس. لما تضيف الرقم وتحوّل للبروكر، الاستفسار بيبقى ليد.", "Enquiries from Bayut, Dubizzle and Nawy: name and link only. Add the phone and assign a broker, and it becomes a lead.")}</p>
${pasteBox(brokers, lang)}
${rows.length
  ? html`<ul class="portal-list">${rows.map((e) => enquiryRow(e, brokers, lang))}</ul>`
  : emptyState({ lang, text: L(lang, "مفيش استفسارات لسه.", "No enquiries yet."), retry: false })}
${owner ? html`<form method="post" action="/app/portal-enquiries/alerts" class="ui-card ui-compact-form portal-alerts"><label><input type="checkbox" name="on" value="1" ${alertsOn ? "checked" : ""}> ${L(lang, "تنبيهات الاستفسارات ليا (إنت المالك بس)", "Enquiry alerts for me (the owner only)")}</label><button type="submit" class="ui-btn quiet sm">${L(lang, "حفظ", "Save")}</button></form>` : ""}</div>`;
}

/** Loads and renders the tab for a manager. */
async function panel(pool, actor, lang, extra = {}) {
  const [rows, brokers, me] = await Promise.all([
    Enquiries.list(pool, actor),
    pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 AND is_active ORDER BY name", [actor.agency_id]).then((r) => r.rows),
    pool.query("SELECT notify_prefs FROM brokers WHERE id = $1", [actor.id]).then((r) => r.rows[0] || {})
  ]);
  const alertsOn = !Enquiries.isMuted({ ...actor, notify_prefs: me.notify_prefs });
  return enquiriesPanel({ rows, brokers, lang, owner: Authz.isAgencyOwner(actor), alertsOn, ...extra });
}

/** The notice for ?done= / ?error= on the tab's address. */
function noticeFor(lang, query = {}) {
  const key = query.done;
  if (key && NOTICES[key]) return html`<p class="card notice ok" role="status">${L(lang, NOTICES[key][0], NOTICES[key][1])}</p>`;
  if (query.error) return html`<p class="card notice bad" role="alert">${L(lang, ERRORS[query.error]?.[0] || NOTICES.error[0], ERRORS[query.error]?.[1] || NOTICES.error[1])}</p>`;
  return "";
}

const TAB = "/app/leads?tab=portal";
const back = (qs) => `${TAB}&${qs}`;

const assignment = (brokerId) => brokerId === "round_robin" ? { roundRobin: true } : { brokerId };

function register(web, { pool }) {
  const managersOnly = (req, res) => {
    const lang = langOf(req);
    if (Authz.isManager(req.session.broker)) return true;
    res.status(403).type("text/plain").send(L(lang, "للمديرين بس", "Managers only"));
    return false;
  };

  // The old address: the tab inside Leads.
  web.get("/portal-enquiries", (req, res) => {
    if (!managersOnly(req, res)) return undefined;
    const key = req.query.done;
    return res.redirect(303, key && NOTICES[key] ? back(`done=${encodeURIComponent(key)}`) : TAB);
  });

  // The paste box: keeps the message as an enquiry; with a phone and a broker it becomes a lead in the same step.
  web.post("/portal-enquiries/paste", async (req, res) => {
    if (!managersOnly(req, res)) return undefined;
    const actor = req.session.broker;
    const message = String(req.body.message || "").slice(0, 4000);
    const phone = String(req.body.phone || "").trim();
    const brokerId = String(req.body.broker_id || "").trim();
    if (phone && !Phone.toE164(phone)) return res.redirect(303, back("error=phone_invalid"));
    const cap = await Enquiries.capture(pool, actor, message);
    if (cap.outcome === "not_enquiry") return res.redirect(303, back("error=not_enquiry"));
    if (cap.outcome !== "created" && cap.outcome !== "repeat") return res.redirect(303, back("error=error"));
    if (phone && brokerId) {
      const r = await Enquiries.assign(pool, actor, cap.outcome === "repeat" ? cap.id : cap.enquiry.id, { phone, ...assignment(brokerId) });
      if (r.error) return res.redirect(303, back(`error=${encodeURIComponent(r.error)}`));
      return res.redirect(303, back(`done=${r.outcome === "created" ? "assigned" : r.outcome === "colleague" ? "colleague" : "merged"}`));
    }
    return res.redirect(303, back(cap.outcome === "repeat" ? "done=repeat" : "done=saved"));
  });

  web.post("/portal-enquiries/:id/assign", async (req, res) => {
    if (!managersOnly(req, res)) return undefined;
    const r = await Enquiries.assign(pool, req.session.broker, req.params.id, { phone: req.body.phone, ...assignment(req.body.broker_id) });
    if (r.error) return res.redirect(303, back(`error=${encodeURIComponent(r.error)}`));
    const done = r.outcome === "created" ? "assigned" : r.outcome === "colleague" ? "colleague" : "merged";
    return res.redirect(303, back(`done=${done}`));
  });

  web.post("/portal-enquiries/:id/link", async (req, res) => {
    if (!managersOnly(req, res)) return undefined;
    const r = await Enquiries.linkUnit(pool, req.session.broker, req.params.id, req.body.unit_code);
    if (r.error) return res.redirect(303, back(`error=${encodeURIComponent(r.error)}`));
    return res.redirect(303, back("done=linked"));
  });

  web.post("/portal-enquiries/alerts", async (req, res) => {
    const lang = langOf(req);
    const r = await Enquiries.setAlerts(pool, req.session.broker, req.body.on === "1");
    if (r.error) return res.status(403).type("text/plain").send(L(lang, "للمالك بس", "Owner only"));
    return res.redirect(303, back("done=saved"));
  });
}

module.exports = { register, panel, noticeFor };
