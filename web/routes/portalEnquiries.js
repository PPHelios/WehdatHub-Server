// web/routes/portalEnquiries.js — "Portal enquiries", a tab of Leads (/app/leads?tab=portal): managers and the owner. Each enquiry from
// Bayut, Dubizzle, Property Finder or Nawy: add the phone (it becomes a lead, the ad link in its log), and a broker now or later.
// The owner can mute the alerts for himself only, in Settings; managers always hear. Brokers never see it. The old address
// /app/portal-enquiries redirects to the tab; the forms still post here and come back to it.
"use strict";

const Kit = require("../views/kit");

const Authz = require("../../lib/authz");
const Enquiries = require("../../services/portalEnquiries");
const { html, raw } = require("../html");

const { emptyState } = require("../views/empty");
const { L } = require("../../lib/copy");
const { phoneField } = require("../views/phoneHelp");
const { icon } = require("../icons");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const NOTICES = {
  saved: ["اتحفظ.", "Saved."],
  assigned: ["اتحول لليد.", "Now a lead."],
  colleague: ["الرقم ده لليد عند زميل: اتسجل الاستفسار عنده ومفيش تفاصيل ظاهرة.", "The phone belongs to a colleague's lead: the enquiry was noted there, no details shown."],
  merged: ["الرقم كان لليد موجود: اتضاف لليد، والبروكر بتاعه لسه معاه.", "The phone was already a lead: merged into it, and its broker stays."],
  repeat: ["الاستفسار ده اتسجل قبل كده (آخر يوم). مش هيتسجل تاني.", "This enquiry was already kept in the last day. It was not kept twice."],
  error: ["حصلت مشكلة. اتأكد من البيانات وحاول تاني.", "Something went wrong. Check the details and try again."]
};
const ERRORS = {
  no_rotation_broker: ["مفيش بروكر متاح للتوزيع بالدور دلوقتي.", "No broker is available for round-robin assignment."],
  not_enquiry: ["الرسالة دي مش رسالة استفسار من بوابة (Bayut أو Dubizzle أو Property Finder أو Nawy).", "That is not a portal enquiry message (Bayut, Dubizzle, Property Finder or Nawy)."],
  phone_invalid: ["الرقم مش مظبوط.", "The phone number isn't valid."],
  already_assigned: ["الاستفسار ده اتحول قبل كده.", "This enquiry was already assigned."],
  erased_before: ["الرقم ده اتمسح قبل كده بطلب الليد.", "This number was erased at the lead's request."],
  assignee: ["البروكر ده مش متاح دلوقتي.", "That broker isn't available."],
  assignee_away: ["البروكر ده في إجازة.", "That broker is away."]
};

const when = (d, lang) => (d ? new Date(d).toLocaleString(lang === "en" ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", dateStyle: "medium", timeStyle: "short" }) : "");

/** The paste box: the portal's message from WhatsApp and the lead's phone (a lead comes with a phone); the broker can be chosen later. */
function pasteBox(brokers, lang) {
  return html`<form method="post" action="/app/portal-enquiries/paste" class="ui-card ui-form-page ui-compact-form portal-form" data-portal-paste>
  <label for="portal-msg" class="portal-msg">${L(lang, "حط رسالة الموقع هنا", "Paste the portal message here")}</label>
  <textarea class="portal-msg" id="portal-msg" name="message" rows="5" maxlength="4000" required placeholder="${L(lang, "انسخ رسالة الاستفسار من واتساب وحطّها هنا", "Paste the enquiry message you got on WhatsApp")}"></textarea>
  ${phoneField(lang, { name: "phone", label: L(lang, "رقم الليد *", "Lead phone *"), required: true })}
  <label>${L(lang, "البروكر (اختياري)", "Broker (optional)")}<select name="broker_id">
    <option value="">${L(lang, "اختار بعدين", "Choose later")}</option>
    <option value="round_robin">${L(lang, "وزّع بالدور", "Assign by round robin")}</option>
    ${brokers.map((b) => html`<option value="${b.id}">${b.name}</option>`)}
  </select></label>
  ${Kit.button({ type: "submit", cls: "portal-go", icon: "inbox", label: L(lang, "اقرأ الرسالة", "Read message") })}
</form>`;
}

function enquiryRow(e, brokers, lang) {
  const action =
    e.status === "assigned"
      ? html`<p class="portal-done">${icon("check", 15)} ${e.lead_ref ? html`<bdi dir="ltr">L-${String(e.lead_ref).padStart(4, "0")}</bdi> ·` : ""} ${e.assignee_name || ""}${e.merged ? html` <span class="ui-muted">(${L(lang, "اتضاف لليد موجود", "merged into a lead")})</span>` : ""}</p>`
      : html`<form method="post" action="/app/portal-enquiries/${e.id}/assign" class="ui-compact-form portal-assign">
          ${phoneField(lang, { name: "phone", label: L(lang, "الرقم", "Phone"), required: true, hideLabel: true })}
          <select name="broker_id" aria-label="${L(lang, "البروكر", "Broker")}">
            <option value="">${L(lang, "اختار بعدين", "Choose later")}</option>
            <option value="round_robin">${L(lang, "وزّع بالدور", "Assign by round robin")}</option>
    ${brokers.map((b) => html`<option value="${b.id}">${b.name}</option>`)}
          </select>
          ${Kit.button({ type: "submit", size: "sm", label: L(lang, "حوّل لليد", "Make a lead") })}
        </form>`;
  return html`<li class="ui-card portal-card" data-enquiry="${e.id}">
    <p class="portal-head"><strong>${e.client_name || "—"}</strong> ${Kit.tag({ text: e.portal })} <span class="ui-muted"${lang === "en" ? raw(' dir="ltr"') : ""}>${when(e.created_at, lang)}</span></p>
    ${action}</li>`;
}

/** The tab's content (inside the Leads page): the intro, the paste box and the enquiries. The owner's mute is in Settings. */
function enquiriesPanel({ rows, brokers, lang, notice }) {
  return html`<div class="ui-form-col">${notice || ""}
<p class="ui-muted portal-intro">${L(lang, "استفسارات Bayut وDubizzle وProperty Finder وNawy. ضيف رقم الليد يتحول لليد، ولينك الإعلان بيتسجل في سجل الليد.", "Enquiries from Bayut, Dubizzle, Property Finder and Nawy. Add the lead's phone and it becomes a lead; the ad link is saved in the lead's log.")}</p>
${pasteBox(brokers, lang)}
${rows.length
  ? html`<ul class="portal-list">${rows.map((e) => enquiryRow(e, brokers, lang))}</ul>`
  : emptyState({ lang, text: L(lang, "مفيش استفسارات لسه.", "No enquiries yet."), retry: false })}
</div>`;
}

/** Loads and renders the tab for a manager. */
async function panel(pool, actor, lang, extra = {}) {
  const [rows, brokers] = await Promise.all([
    Enquiries.list(pool, actor),
    pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 AND is_active AND lower(role) <> 'data_entry' ORDER BY name", [actor.agency_id]).then((r) => r.rows)
  ]);
  return enquiriesPanel({ rows, brokers, lang, ...extra });
}

/** The notice for ?done= / ?error= on the tab's address. */
function noticeFor(lang, query = {}) {
  const key = query.done;
  if (key && NOTICES[key]) return Kit.notice({ tone: "ok", text: L(lang, NOTICES[key][0], NOTICES[key][1]) });
  if (query.error) return Kit.notice({ tone: "bad", text: L(lang, ERRORS[query.error]?.[0] || NOTICES.error[0], ERRORS[query.error]?.[1] || NOTICES.error[1]) });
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

  // The paste box: keeps the message as an enquiry and makes it a lead in the same step; the ad link goes in the lead's log.
  web.post("/portal-enquiries/paste", async (req, res) => {
    if (!managersOnly(req, res)) return undefined;
    const r = await Enquiries.paste(pool, req.session.broker, { message: req.body.message, phone: req.body.phone, brokerId: req.body.broker_id });
    if (r.error) return res.redirect(303, back(`error=${encodeURIComponent(r.error)}`));
    return res.redirect(303, back(`done=${r.outcome === "created" ? "assigned" : r.outcome === "colleague" ? "colleague" : "merged"}`));
  });

  web.post("/portal-enquiries/:id/assign", async (req, res) => {
    if (!managersOnly(req, res)) return undefined;
    const r = await Enquiries.assign(pool, req.session.broker, req.params.id, { phone: req.body.phone, ...assignment(req.body.broker_id) });
    if (r.error) return res.redirect(303, back(`error=${encodeURIComponent(r.error)}`));
    const done = r.outcome === "created" ? "assigned" : r.outcome === "colleague" ? "colleague" : "merged";
    return res.redirect(303, back(`done=${done}`));
  });

}

module.exports = { register, panel, noticeFor };
