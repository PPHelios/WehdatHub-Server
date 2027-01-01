// web/routes/leads.js — The CRM on the web (Release 3 step 5): the leads list (tabs, search, filters,
// managers' pipeline), adding a lead (fill from a message or a voice note, the duplicate notice before saving),
// the lead page (real Call and WhatsApp, stage, follow-up, note, assign, timeline) and the web share target.
// Every write goes through services/leads.js with the version the page was opened at: a change made meanwhile
// (on WhatsApp or another tab) is a 409, never an overwrite.
"use strict";

const Kit = require("../views/kit");
const { shortlistBar } = require("../views/units");
const { pageHeading, workspaceSearch, workspaceFilters, dateTimeField, openRow } = require("../views/ui");

const ReviewList = require("../../services/reviewList");
const Leads = require("../../services/leads");
const Today = require("../../services/today");
const Campaigns = require("../../services/campaigns");
const Portal = require("./portalEnquiries");
const LeadRules = require("../../services/leadRules");
const IntakeUrls = require("../../services/leadIntake");
const Leases = require("../../services/leases");
const FollowUpDrafts = require("../../services/followUpDrafts");
const LeadMerge = require("../../services/leadMerge");
const ShowingReason = require("../../services/showingReason");
const LeadOffers = require("../../services/leadOffers");
const { reasonsFor } = require("../../domain/matchReasons");
const { refusalReasons } = require("../../domain/refusals");
const LeadRequests = require("../../services/leadRequests");
const OpenedLinks = require("../../services/openedLinks");
const ShareLinks = require("../../lib/shareLinks");
const { linkSummary, previousShare } = require("./openedLinks");
const Privacy = require("../../services/privacy");
const Viewings = require("../../services/viewings");
const AI = require("../../lib/ai");
const AiBlock = require("../../lib/aiBlock");
const RateLimit = require("../../lib/rateLimit");
const Store = require("../../lib/listingStore");
const Card = require("../../domain/leadCard");
const Stages = require("../../domain/leadStages");
const Intake = require("../../domain/leadIntake");
const Phone = require("../../domain/phone");
const SearchLink = require("../../domain/searchLink");
const Q = require("../../domain/searchQuery");
const ReadCaps = require("../../lib/readCaps");
const { isManager, isAgencyOwner, isTeamLead, isCrmOwner, canCollaborateLead, canEditLead, canReassignLead, canView } = require("../../lib/authz");
const { logOperation } = require("../../lib/db");
const Session = require("../session");
const { uploads, VOICE } = require("../uploads");
const ErrorText = require("../../lib/errorText");
const { html, raw, phoneLtr, phoneOrText } = require("../html");
const { icon } = require("../icons");
const UnitPrivacy = require("../../services/unitPrivacy");
const Portfolio = require("../../services/privatePortfolio");
const { assignee } = require("../views/assignee");
const UnitOwners = require("../../services/unitOwners");
const V = require("../views/leads");
const { guidedEmpty, sampleLink } = require("../views/empty");
const { button } = require("../views/kit");
const { coachTip } = require("../views/coach");
const { templatesFor } = require("../../domain/clientMessageTemplates");
const { refineForm, placeList } = require("../views/searchForm");
const Vis = require("../../lib/visibility");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const PAGE = 20;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const BULK_LEAD = /^(L-\d{4,7}):(\d+)$/;
const mayBulkAssign = (broker) => !isCrmOwner(broker) && (isManager(broker) || isTeamLead(broker)) &&
  (!broker.workspace || require("../../domain/segments").allows(broker.workspace, "assignLeads"));
/** The ⓘ beside a WhatsApp send: the message with {placeholders} for what it fills in (in the client's language). */
const tip = (text, lang) => html`<details class="tip"><summary aria-label="${L(lang, "شكل الرسالة", "What the message looks like")}">${icon("help", 18)}</summary><div class="tip-body"><p>${text}</p></div></details>`;
const clientLangOf = (lead, lang) => (lead.lang === "en" || lead.lang === "ar" ? lead.lang : lang);
// The time picker's hours (Cairo) and a safe datetime-local value from a query string.
const PICK_HOURS = [9, 10, 11, 12, 13, 14, 16, 17, 18, 19, 20, 21];
const validPicked = (v) => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(v || "")) ? Stages.fromCairoLocal(v) : null);
const HOME_TABS = ["calls_today", "overdue_calls", "viewings_today", "overdue_viewings", "hot"];
const TABS = ["all", ...Stages.STAGES, "upcoming", "rotation", "after_viewing", "due_today", "overdue", "no_answer", "no_next_step", "private", "portal"];
const mayNudge = (b) => isManager(b) || isTeamLead(b);
/** A same-site list address to come back to after a one-click action (never an outside link). */
// A lead list, or Today ("/app/": the live lead card's buttons).
const backTo = (v) => (/^\/app\/(?:leads)?(?:[?#][^\s]*)?$/.test(String(v || "")) ? String(v) : "/app/leads");
const withParam = (url, k, v) => url.replace(/#.*$/, "") + (url.includes("?") ? "&" : "?") + `${k}=${encodeURIComponent(v)}`;
const isSoloOwner = (broker) => isAgencyOwner(broker) && broker.workspace?.mode === "solo";
const upload = uploads([VOICE], { pool: "ai" }); // voice notes are read by the AI: the AI pool of slots

Session.allowMultipart(/^\/leads\/extract$/);

const VIEWING_STATUS = {
  proposed: ["اتبعتت لليد، مستنية تأكيده", "Sent to the client, waiting for confirmation"],
  confirmed: ["الليد أكّد", "The client confirmed"],
  reschedule: ["الليد عايز ميعاد تاني", "The client asks for another time"],
  cancelled: ["اتلغت (اتعمل ميعاد أحدث)", "Replaced by a newer showing"],
  attended: ["الليد حضر", "The client came"],
  no_show: ["الليد ماحضرش", "The client did not come"]
};

/** The data for the date and hour picker: the broker's other bookings for the coming year. */
async function pickerData(pool, broker, lead, lang) {
  const from = Stages.fromCairoLocal(`${Stages.cairoDay()}T00:00`);
  // shortcut: the service returns at most 500 bookings, soonest first; fetch by picked day if a broker ever has more.
  const rows = await Viewings.slots(pool, broker, { from, to: new Date(from.getTime() + 366 * 86400000) });
  return {
    today: Stages.cairoDay(),
    // This client's own booking is left out: saving moves it.
    items: rows.filter((r) => String(r.ref) !== String(lead.ref)).map((r) => ({ at: Stages.toCairoLocal(r.at), kind: r.kind, name: r.name || Card.refLabel(r.ref) })),
    text: {
      day: L(lang, "التاريخ بتوقيت القاهرة", "Date (Cairo)"), hour: L(lang, "الساعة", "Time"), call: L(lang, "مكالمة", "Call"), showing: L(lang, "معاينة", "Showing"),
      taken: L(lang, "الميعاد ده فيه معاينة مع", "This time already has a showing with"), anyway: L(lang, "احجز برضه", "Book anyway")
    }
  };
}

/** The lead's viewing: its status and the client's answer, calendar links, and the form that sends a (new) one. */
function viewingSection({ lead, viewing: v, unit, path, hidden, lang, slots, pickedAt = null, askedCode = "" }) {
  const open = v && Viewings.OPEN.includes(v.status);
  const entry = open ? Viewings.calendarEntry(v, { lang, forBroker: true, leadLabel: `${Card.refLabel(lead.ref)} · ${Card.displayName(lead, lang)}` }) : null;
  const at = pickedAt ? new Date(pickedAt) : open && v.status === "reschedule" && v.client_proposed_at ? v.client_proposed_at : open ? v.starts_at : lead.follow_up_kind === "viewing" && lead.follow_up_status === "open" ? lead.next_follow_up_at : null;
  const msgLang = clientLangOf(lead, lang);
  return html`<section class="ui-card" id="viewing"><div class="ui-card-head"><h2>${icon("home", 18)} ${L(lang, "المعاينة", "Showing")}${open ? html` ${Kit.tag({ text: VIEWING_STATUS[v.status][lang === "en" ? 1 : 0], tone: "info" })}` : ""}</h2><div class="schedule-info">${icon("calendar",16)} <a href="/app/calendar" target="_blank" rel="noopener">${L(lang, "راجع المعاينات الجاية", "Review upcoming showings")}</a></div></div>
  <p class="ui-form-hint">${L(lang, "ابعت ميعاد مقترح لليد على واتساب للتأكيد.", "Send a proposed time via WhatsApp for confirmation.")}</p>
  ${v
    ? html`<div data-viewing-status="${v.status}">
    <p><strong>${Viewings.whenLabel(v.starts_at, lang)}</strong>${v.place ? html` · ${icon("pin", 14)} ${v.place}` : ""}${v.code ? ` · ${v.code}` : ""}</p>
    <p>${VIEWING_STATUS[v.status][lang === "en" ? 1 : 0]}</p>
    ${v.status === "reschedule" && v.client_proposed_at ? html`<p>${L(lang, "الميعاد اللي اقترحه", "Suggested time")}: <strong>${Viewings.whenLabel(v.client_proposed_at, lang)}</strong></p>` : ""}
    ${v.status === "reschedule" && v.client_note ? html`<p>${icon("chat", 14)} ${v.client_note}</p>` : ""}
    ${open ? html`<div class="row">${Kit.button({ href: `${path}/viewing.ics`, label: L(lang, "ضيفها للتقويم", "Add to my calendar"), variant: "quiet" })}${Kit.button({ href: Viewings.googleCalendarUrl(entry), label: "Google Calendar", variant: "quiet", attrs: { target: "_blank", rel: "noopener" } })}</div>
    <div class="row" data-viewing-outcomes>
      <form method="post" action="${path}/stage" class="inline">${hidden}<input type="hidden" name="stage" value="negotiation">${Kit.button({ label: L(lang, "مهتم (تفاوض)", "Interested → Negotiation"), variant: "quiet" })}</form>
      <form method="post" action="${path}/stage" class="inline">${hidden}<input type="hidden" name="stage" value="interested">${Kit.button({ label: L(lang, "عايز بدايل", "Needs alternatives"), variant: "quiet" })}</form>
      ${Kit.button({ href: "#follow-up", label: L(lang, "محتاج وقت", "Needs time"), variant: "quiet" })}
      <form method="post" action="${path}/showing" class="inline">${hidden}<input type="hidden" name="came" value="0">${Kit.button({ label: L(lang, "مجاش المعاينة", "Didn't attend"), variant: "quiet" })}</form>
    </div>
    <form method="post" action="${path}/viewing/cancel" class="row" data-confirm="${L(lang, "تلغي المعاينة دي؟", "Cancel this showing?")}">${hidden}${Kit.button({ label: L(lang, "الغي المعاينة", "Cancel showing"), variant: "quiet", danger: true })}</form>` : ""}
  </div>`
    : ""}
  <form method="post" action="${path}/viewing" class="grid ui-compact-form">${hidden}
    ${dateTimeField({ label: L(lang, "التاريخ والوقت بتوقيت القاهرة", "Date and time (Cairo)"), value: at ? Stages.toCairoLocal(at) : Stages.nextHourLocal(), slots })}

    <label>${L(lang, "كود الوحدة (اختياري)", "Unit code (optional)")}<input name="unit" dir="ltr" value="${askedCode || (open && v.code) || unit?.code || ""}"></label>
    <label>${L(lang, "لغة الرسالة لليد", "Message language")}<select name="msg_lang"><option value="ar"${msgLang === "ar" ? html` selected` : ""}>العربية</option><option value="en"${msgLang === "en" ? html` selected` : ""}>English</option></select></label>
    <label>${L(lang, "المكان", "Place")}<input name="place" maxlength="200" value="${(open && v.place) || unit?.mapsUrl || ""}" placeholder="${L(lang, "مثلاً: بوابة 3، هايد بارك", "e.g. Gate 3, Hyde Park")}"></label>
    ${unit?.mapsUrl ? "" : html`<p class="muted ui-small">${L(lang, "اختياري: ابعت لليد مكان المقابلة.", "Optional: send the client the meeting point.")} ${Kit.button({ label: L(lang, "استخدم مكاني دلوقتي", "Use where I am now"), type: "button", variant: "quiet", size: "sm", icon: "pin", data: { "my-location": true, fail: L(lang, "مقدرناش نجيب مكانك.", "Couldn't get your location.") }, attrs: { hidden: true } })}</p>`}
    <div class="row">${Kit.button({ label: v ? L(lang, "ابعت ميعاد جديد لليد", "Send a new time to the client") : L(lang, "ابعت الميعاد لليد على واتساب", "Send the time to the client on WhatsApp") })}${tip(templatesFor(clientLangOf(lead, lang)).viewing, lang)}</div>
  </form>
</section>`;
}

const OFFER_STATUS = { open: ["مفتوح", "Open", "ok"], expired: ["المدة خلصت", "Expired", "warn"], countered: ["اترد عليه", "Countered", ""], accepted: ["اتقبل", "Accepted", "ok"], declined: ["اترفض", "Declined", ""] };

/** The offers so far, newest first, with the answer buttons on the one still waiting; then the next stage (a suggestion) and the form. */
function offersSection({ offers, lead, unit, path, hidden, lang, canEdit }) {
  if (!canEdit && !offers.items.length) return "";
  const by = (o) => (o.by === "owner" ? L(lang, "المالك", "Owner") : L(lang, "الليد", "Client"));
  const reply = (o, status, label, glyph) => html`<form method="post" action="${path}/offers/answer" class="inline">${hidden}<input type="hidden" name="offer" value="${o.id}"><input type="hidden" name="status" value="${status}">${Kit.button({ label, variant: "quiet", size: "sm", icon: glyph })}</form>`;
  return html`<section class="ui-card" id="offers"><h2>${icon("deal", 18)} ${L(lang, "عروض السعر", "Price offers")}</h2>
  ${offers.items.length ? html`<ul>${offers.items.map((o) => {
    const [ar, eng, tone] = OFFER_STATUS[o.status];
    const more = [by(o), o.unit, o.depositText ? `${L(lang, "عربون", "Deposit")} ${o.depositText}` : "", o.validUntil ? `${L(lang, "لحد", "Until")} ${o.validUntil}` : ""].filter(Boolean).join(" · ");
    return html`<li data-offer="${o.status}"><strong>${o.amountText}</strong> ${Kit.tag({ text: L(lang, ar, eng), tone })} <span class="ui-muted">${more}</span>
    ${canEdit && ["open", "expired"].includes(o.status) ? html`<div class="ui-row">${reply(o, "accepted", L(lang, "اتقبل", "Accepted"), "check")}${reply(o, "declined", L(lang, "اترفض", "Declined"), "")}</div>` : ""}</li>`;
  })}</ul>` : html`<p class="ui-form-hint">${L(lang, "سجّل عرض الليد أو رد المالك، وهنفكرك قبل ما يخلص بيوم.", "Record the client's offer or the owner's reply. You'll be reminded a day before it ends.")}</p>`}
  ${canEdit && offers.suggestStage ? html`<form method="post" action="${path}/stage" class="ui-row" data-offer-stage="${offers.suggestStage}">${hidden}<input type="hidden" name="stage" value="${offers.suggestStage}">${Kit.button({ label: L(lang, `انقل المرحلة: ${Stages.stageLabel(offers.suggestStage, lang)}`, `Move to ${Stages.stageLabel(offers.suggestStage, lang)}`), variant: "quiet" })}</form>` : ""}
  ${canEdit && !Stages.isClosed(lead.stage) ? html`<details${offers.items.length ? "" : html` open`}><summary>${offers.items.length ? L(lang, "عرض جديد أو رد", "New offer or reply") : L(lang, "سجّل عرض", "Record an offer")}</summary>
  <form method="post" action="${path}/offers" class="grid ui-compact-form">${hidden}
    <label>${L(lang, "المبلغ *", "Amount *")}<input name="amount" required inputmode="decimal" data-money dir="ltr" maxlength="40"></label>
    <label>${L(lang, "مين عرض", "Who offered")}<select name="by"><option value="client">${L(lang, "الليد", "Client")}</option><option value="owner">${L(lang, "المالك", "Owner")}</option></select></label>
    <label>${L(lang, "ساري لحد (اختياري)", "Valid until (optional)")}<input type="date" name="valid_until" min="${Stages.cairoDay()}"></label>
    <label>${L(lang, "العربون (اختياري)", "Deposit (optional)")}<input name="deposit" inputmode="decimal" data-money dir="ltr" maxlength="40"></label>
    <label>${L(lang, "كود الوحدة (اختياري)", "Unit code (optional)")}<input name="unit" dir="ltr" maxlength="40" value="${offers.items[0]?.unit || unit?.code || ""}"></label>
    <div class="row">${Kit.button({ label: L(lang, "حفظ العرض", "Save the offer") })}</div>
  </form></details>` : ""}
</section>`;
}

const activeBrokers = (pool, agencyId) => Leads.brokersWithLoad(pool, agencyId);

/** Form fields → captureLead input. */
function inputOf(body, manager, solo = false) {
  const source = body.source === "other" ? String(body.source_other || "").trim() : String(body.source || "").trim();
  return {
    phones: [body.phone1, body.phone2, body.phone3].map((p) => String(p || "").trim()).filter(Boolean),
    name: body.name,
    kind: body.kind || "buyer",
    source: source || "Web",
    lawfulBasis: body.lawful_basis ?? body.lawfulBasis,
    notes: body.notes,
    // A solo owner has nothing to choose: leave it unset so the lead is theirs.
    assignTo: solo ? undefined : manager ? body.assign_to || null : null,
    allowErased: body.allow_erased === "1",
    campaignId: /^[0-9a-f-]{36}$/i.test(String(body.campaign_id || "")) ? body.campaign_id : undefined
  };
}

/** The duplicate notice for the phones on the form (before saving). */
async function duplicateNotice(pool, broker, body, lang) {
  for (const [field, raw] of [["phone1", body.phone1], ["phone2", body.phone2]].filter(([, r]) => r)) {
    const e164 = Phone.toE164(raw);
    // A wrong number is shown under its own box (the box's note), not as a second message here.
    if (!e164) return html`<span hidden data-bad-phone="${field}"></span>`;
    const found = await Leads.findByPhone(pool, broker, e164);
    if (found.lead) {
      return Kit.notice({ tone: "info", text: html`${L(lang, "الرقم ده متسجل بالفعل:", "This number is already saved:")} <a href="${V.leadPath(found.lead)}">${Card.refLabel(found.lead.ref)} · ${phoneOrText(Card.displayName(found.lead, lang))}</a>. ${L(lang, "الحفظ هيضيف لليد ده.", "Saving adds to that lead.")}` });
    }
    if (found.elsewhere) return Kit.notice({ tone: "bad", text: L(lang, "الرقم ده ليد مع زميل. لو حفظت، مديرك هيتبلّغ.", "This number is a colleague's client. If you save, your manager is told.") });
    if (await Leads.wasErased(pool, broker, e164)) return Kit.notice({ tone: "bad", text: L(lang, "الليد ده طلب قبل كده إن بياناته تتمسح.", "This client asked earlier for their data to be deleted.") });
  }
  return "";
}

/** One tap after a showing; leaving it is fine. */
function showingReasonCard(ask, path, csrf, lang) {
  if (!ask) return "";
  return Kit.card({ title: L(lang, "إيه رأي الليد في المعاينة؟", "What did the client think?"), data: { "showing-reason": ask.eventId }, body: html`
    <form method="post" action="${path}/showing-reason" class="row wrap"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="event" value="${ask.eventId}">
    ${Object.entries(ShowingReason.REASONS).map(([key, words]) => Kit.button({ label: L(lang, ...words), variant: "quiet", size: "sm", name: "reaction", value: key }))}</form>` });
}

/** "Came / didn't come" on a late showing: the same two answers as the app, each confirmed because it can't be taken back here. */
function showingButtons(row, csrf, lang) {
  const who = row.name || Card.refLabel(row.ref);
  return html`<form method="post" action="${V.leadPath(row, "/showing")}" class="row actions"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${row.version}">
${button({ label: L(lang, "حضر", "Came"), size: "sm", name: "came", value: "1", confirm: L(lang, `\u200f${who} حضر المعاينة؟`, `Did ${who} come to the showing?`) })}
${button({ label: L(lang, "مجاش", "No show"), size: "sm", variant: "quiet", name: "came", value: "0", confirm: L(lang, `\u200f${who} مجاش المعاينة؟`, `${who} did not come?`) })}</form>`;
}

/** What a Home live-card button did, in one line: { notice, bad }. A conflict means someone changed the lead; the card refreshes. */
function homeResult(r, path, outcome, ref, lang) {
  if (r.ok || r.unchanged) {
    if (path === "undo") return { notice: L(lang, "اتلغى.", "Undone."), bad: false };
    const undo = r.eventId ? { undo: { url: `/app/leads/${ref}/undo`, event: String(r.eventId), label: L(lang, "رجّعها", "Undo") } } : {};
    if (path === "follow-up/done") return { notice: L(lang, `${ref}: المتابعة خلصت.`, `${ref}: follow-up done.`), bad: false, ...undo };
    if (path === "contacted") return { notice: outcome === "no_answer" ? L(lang, `${ref}: ما ردش.`, `${ref}: no answer.`) : L(lang, `اتسجل إنك كلمت ${ref}.`, `Marked ${ref} as called.`), bad: false, ...undo };
    return { notice: L(lang, `${ref} اتسلّم.`, `${ref} assigned.`), bad: false };
  }
  if (r.conflict) return { notice: L(lang, `${ref} اتعدل من مكان تاني. القائمة اتحدّثت؛ جرّب تاني.`, `${ref} was changed elsewhere. The list is updated; try again.`), bad: true };
  if (r.error === "forbidden") return { notice: L(lang, "مش مسموح.", "Not allowed."), bad: true };
  return { notice: ErrorText.ofOrGeneric(r.error, lang), bad: true };
}

/**
 * The answer to an in-place post from Home: 204 with an htmx "homeChanged" event, so the live card, the tiles and the
 * agenda reload with their own scope and filter. Header values are ASCII only, so the line's letters are JSON escapes.
 */
function homeChanged(res, detail) {
  const json = JSON.stringify({ homeChanged: detail }).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return res.set("HX-Trigger", json).set("Cache-Control", "private, no-store").status(204).end();
}

/** The one-line result of a one-click action on the list (query flags set by the redirect). */
function listNotice(q, lang) {
  const n = /^(\d{1,3}),(\d{1,3}),([01])$/.exec(String(q.nudged || ""));
  const ref = (k) => (/^L-\d{4,7}$/.test(String(q[k] || "")) ? q[k] : null);
  const picks = [
    ref("called") && [L(lang, `اتسجل إنك كلمت ${q.called}.`, `Marked ${q.called} as called.`), "ok"],
    ref("noanswer") && [L(lang, `${q.noanswer}: ما ردش.`, `${q.noanswer}: no answer.`), "ok"],
    q.nudge === "sent" && [L(lang, "اتبعتله تنبيه.", "Nudge sent."), "ok"],
    q.nudge === "recent" && [L(lang, "اتبعتله تنبيه من شوية.", "Already nudged recently."), "warn"],
    q.nudge === "none" && [L(lang, "مفيش حد يتنبّه.", "Nobody to nudge."), "warn"],
    n && [L(lang, `اتنبه ${n[1]} بروكر، و${n[2]} اتنبهوا قبل كده في آخر ساعتين.${n[3] === "1" ? " فيه أكتر من 100 ليد متأخرة؛ شغّل التنبيه تاني بعد ما تخلص دول." : ""}`, `Nudged ${n[1]} broker(s). ${n[2]} were already nudged in the last 2 hours.${n[3] === "1" ? " More than 100 overdue leads; run it again after these are handled." : ""}`), "ok"],
    !(q.distributed === "0" && Number(q.refused) > 0) && /^\d{1,3}$/.test(String(q.distributed || "")) && [q.distributed === "0" ? L(lang, "مفيش ليدز من غير بروكر دلوقتي.", "No unassigned leads right now.") : L(lang, `اتوزع ${q.distributed} ليد بالتساوي.`, `Distributed ${q.distributed} leads.`), "ok"],
    /^[1-9]\d{0,2}$/.test(String(q.refused || "")) && [L(lang, `ما اتوزعش ${q.refused} ليد.`, `${q.refused} leads could not be assigned.`), "warn"],
    q.distribute === "failed" && [L(lang, "مفيش بروكرز متاحين للتوزيع دلوقتي.", "No brokers are available to take leads right now."), "warn"]
  ];
  const hit = picks.find(Boolean);
  return hit ? Kit.notice({ tone: hit[1] === "ok" ? "ok" : "warn", data: { "list-notice": true }, text: hit[0] }) : "";
}

const REASON_TONE = { yes: ["ok", "check"], unknown: ["", "help"], no: ["warn", "warn"] };
/** Why a unit fits the request: what was asked and the unit has, what it does not say, and what differs. */
const reasonTags = (reasons, lang) =>
  reasons.length ? html`<span class="ui-row match-reasons" role="group" aria-label="${L(lang, "مناسبة ليه", "Why it fits")}">${reasons.map((r) => Kit.tag({ text: r.text, tone: REASON_TONE[r.state][0], icon: REASON_TONE[r.state][1], data: { reason: r.state } }))}</span>` : "";

function register(web, { pool, page, assets = null }) {
  const writeGate = async (req, res) => {
    const gate = await RateLimit.hit(pool, `crm_write:broker:${req.session.broker.id}`, RateLimit.LIMITS.crmWriteBroker);
    if (gate.allowed) return true;
    res.set("Retry-After", String(gate.retryAfterSec || 60)).status(429).send(L(langOf(req), "تعديلات كتير ورا بعض؛ جرب تاني بعد دقيقة.", "Too many changes; try again in a minute."));
    return false;
  };

  /* ------------------------------------------------------------------ */
  /* The list                                                            */
  /* ------------------------------------------------------------------ */

  web.get("/calendar", async (req, res) => {
    const { broker } = req.session;
    const lang = langOf(req);
    if (isCrmOwner(broker) || require("../../lib/authz").isDataEntry(broker)) return res.sendStatus(403);
    const tomorrow = req.query.tomorrow === "1";
    const view = ["week", "day"].includes(req.query.view) ? req.query.view : "upcoming";
    const now = new Date();
    const validDay = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.day || "")) ? String(req.query.day) : null;
    const anchorDay = validDay ? new Date(`${validDay}T12:00:00Z`) : now;
    const shiftDay = (ymd, delta) => {
      const dt = new Date(`${ymd}T12:00:00Z`);
      dt.setUTCDate(dt.getUTCDate() + delta);
      return dt.toISOString().slice(0, 10);
    };
    const anchorYmd = validDay || Stages.cairoDay(now);
    const weekBack = Stages.cairoWeekBackDays(anchorDay);
    const weekStartYmd = shiftDay(anchorYmd, -weekBack);
    const weekEndYmd = shiftDay(weekStartYmd, 7);
    const homeQueue = ["today", "overdue"].includes(req.query.homeQueue) ? req.query.homeQueue : null;
    const scope = Today.homeScope(broker, req.query.scope);
    const n = Math.max(0, parseInt(req.query.page, 10) || 0);
    if (homeQueue && ReadCaps.answerTooDeep(res, broker, n * PAGE, 10000, lang)) return;
    const from = view === "week"
      ? new Date(`${weekStartYmd}T00:00:00+02:00`)
      : view === "day"
        ? new Date(`${anchorYmd}T00:00:00+02:00`)
        : Stages.cairoDayAt(now, tomorrow ? 1 : 0, 0);
    const to = view === "week"
      ? new Date(`${weekEndYmd}T00:00:00+02:00`)
      : view === "day"
        ? new Date(`${shiftDay(anchorYmd, 1)}T00:00:00+02:00`)
        : Stages.cairoDayAt(now, tomorrow ? 2 : 60, 0);
    const result = homeQueue ? await Leads.listLeads(pool, broker, {
      ...Today.homeLeadScope(broker, scope), viewingTab: homeQueue, showingRows: true, limit: PAGE, offset: n * PAGE
    }, { now }) : null;
    if (result && !(await ReadCaps.allowListRows(res, pool, broker, "leads", result.rows.length, lang, result.rows.map((r) => r.id)))) return;
    const rows = result ? result.rows.map(row => ({ ...row, starts_at: row.at })) : await Viewings.calendarFor(pool, broker, { from, to, limit: view === "week" ? 200 : PAGE, offset: view === "week" ? 0 : n * PAGE });
    const hasMore = result ? result.more : Boolean(rows.hasMore);
    const queuePath = homeQueue ? `/app/calendar?homeQueue=${homeQueue}&scope=${scope}` : view !== "upcoming" ? `/app/calendar?view=${view}&day=${anchorYmd}` : `/app/calendar${tomorrow ? "?tomorrow=1" : ""}`;
    const pageSep = queuePath.includes("?") ? "&" : "?";
    const locale = lang === "en" ? "en-GB" : "ar-EG-u-nu-latn";
    const day = new Intl.DateTimeFormat(locale, { timeZone: "Africa/Cairo", dateStyle: "full" });
    const shortDay = new Intl.DateTimeFormat(locale, { timeZone: "Africa/Cairo", weekday: "short", day: "numeric", month: "short" });
    const time = new Intl.DateTimeFormat(locale, { timeZone: "Africa/Cairo", timeStyle: "short" });
    const groups = new Map();
    const byYmd = new Map();
    for (const row of rows) {
      const dt = new Date(row.starts_at);
      const key = day.format(dt);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
      const ymd = Stages.cairoDay(dt);
      if (!byYmd.has(ymd)) byYmd.set(ymd, []);
      byYmd.get(ymd).push(row);
    }
    const title = L(lang, "التقويم والمعاينات", "Calendar & showings");
    const status = {
      proposed: L(lang, "متحدد", "Scheduled"),
      confirmed: L(lang, "مؤكّد", "Confirmed"),
      reschedule: L(lang, "محتاج ميعاد تاني", "Reschedule requested"),
      attended: L(lang, "الليد حضر", "Attended"),
      no_show: L(lang, "الليد ماحضرش", "No-show"),
      cancelled: L(lang, "اتلغت", "Cancelled")
    };
    const statusTone = { proposed: "tone-neutral", confirmed: "tone-ok", reschedule: "tone-warn", attended: "tone-ok", no_show: "tone-bad", cancelled: "tone-neutral" };
    const calEntry = (row) => html`<li><a class="cal-row" href="${V.leadPath(row)}"><b class="calendar-time">${time.format(new Date(row.starts_at))}</b><span class="cal-who"><span><strong>${row.name || Card.refLabel(row.ref)}</strong>${row.name ? html` <bdi dir="ltr" class="ui-muted">${Card.refLabel(row.ref)}</bdi>` : ""}</span>${row.place || row.code ? html`<span class="ui-muted cal-place">${row.place || ""}${row.place && row.code ? " · " : ""}${row.code ? html`<bdi dir="ltr">${row.code}</bdi>` : ""}</span>` : ""}</span>${homeQueue ? html`<span class="ui-muted">${row.broker_name}</span>` : row.kind === "call" ? Kit.tag({ text: L(lang, "مكالمة متابعة", "Follow-up call"), tone: "info", icon: "phone" }) : Kit.tag({ text: `${L(lang, "معاينة", "Showing")} · ${status[row.status]}`, tone: { "tone-ok": "ok", "tone-warn": "warn", "tone-bad": "bad" }[statusTone[row.status]] || "" })}</a>${homeQueue === "overdue" ? showingButtons(row, req.session.csrf, lang) : ""}</li>`;
    const weekDays = view === "week" ? Array.from({ length: 7 }, (_, i) => shiftDay(weekStartYmd, i)) : [];
    const mainBody = view === "week"
      ? html`<div class="row between">${Kit.button({ href: `/app/calendar?view=week&day=${shiftDay(weekStartYmd, -7)}`, variant: "quiet", size: "sm", label: L(lang, "→ الأسبوع اللي فات", "← Prev week") })}<strong dir="ltr">${weekStartYmd} – ${shiftDay(weekStartYmd, 6)}</strong>${Kit.button({ href: `/app/calendar?view=week&day=${shiftDay(weekStartYmd, 7)}`, variant: "quiet", size: "sm", label: L(lang, "الأسبوع الجاي ←", "Next week →") })}</div>
<div class="cal-week" data-cal-week>${weekDays.map((ymd) => {
  const entries = byYmd.get(ymd) || [];
  const label = shortDay.format(new Date(`${ymd}T12:00:00Z`));
  return html`<section class="ui-card cal-week-day${ymd === Stages.cairoDay(now) ? " is-today" : ""}" data-cal-day="${ymd}">
  <h3><a href="/app/calendar?view=day&day=${ymd}">${label}</a></h3>
  ${entries.length ? html`<ul class="cal-list">${entries.map((row) => html`<li><a class="cal-row" href="${V.leadPath(row)}"><b class="calendar-time">${time.format(new Date(row.starts_at))}</b><span>${row.name || Card.refLabel(row.ref)}</span></a></li>`)}</ul>` : html`<p class="ui-muted ui-small">—</p>`}
</section>`;
})}</div>`
      : html`${view === "day" ? html`<div class="row between">${Kit.button({ href: `/app/calendar?view=day&day=${shiftDay(anchorYmd, -1)}`, variant: "quiet", size: "sm", label: L(lang, "→ اليوم اللي فات", "← Prev day") })}<strong>${day.format(anchorDay)}</strong>${Kit.button({ href: `/app/calendar?view=day&day=${shiftDay(anchorYmd, 1)}`, variant: "quiet", size: "sm", label: L(lang, "اليوم الجاي ←", "Next day →") })}</div>` : ""}
${groups.size ? [...groups].map(([label, entries]) => html`<section class="ui-card cal-day"><h2>${label}</h2><ul class="cal-list">${entries.map(calEntry)}</ul></section>`) : guidedEmpty({ symbol: "calendar", title: L(lang, "مفيش معاينات أو مكالمات في الفترة دي.", "No showings or calls in this period."), text: L(lang, "افتح ليد واحجز له معاينة أو مكالمة متابعة، وهتظهر هنا مع الوقت.", "Open a lead to book a showing or a follow-up call. It will appear here with its time."), href: "/app/leads", label: L(lang, "روح للليدز", "Go to leads") })}`;
    return page(req, res, {
      title, nav: "leads",
      body: html`${Kit.pageHeading({ title })}
<nav class="ui-seg" aria-label="${title}"><a href="/app/calendar"${view === "upcoming" && !tomorrow && !homeQueue ? html` aria-current="page"` : ""}>${L(lang, "المعاينات الجاية", "Upcoming")}</a><a href="/app/calendar?tomorrow=1"${view === "upcoming" && tomorrow ? html` aria-current="page"` : ""}>${L(lang, "بكرة", "Tomorrow")}</a><a href="/app/calendar?view=week&day=${anchorYmd}"${view === "week" ? html` aria-current="page"` : ""}>${L(lang, "الأسبوع", "Week")}</a><a href="/app/calendar?view=day&day=${anchorYmd}"${view === "day" ? html` aria-current="page"` : ""}>${L(lang, "اليوم", "Day")}</a></nav>
${homeQueue ? html`<h2>${homeQueue === "today" ? L(lang, "معاينات النهارده", "Today’s showings") : L(lang, "معاينات متأخرة", "Overdue showings")}</h2>` : ""}
${mainBody}
${view !== "week" && (n || hasMore) ? html`<nav class="row between">${n ? html`<a href="${queuePath}${pageSep}page=${n - 1}">${L(lang, "→ السابق", "← Previous")}</a>` : ""}${hasMore ? html`<a href="${queuePath}${pageSep}page=${n + 1}">${L(lang, "التالي ←", "Next →")}</a>` : ""}</nav>` : ""}`
    });
  });

  /* The lead board: one column per stage, swipe across; drag a card (or pick a stage) to move it. */
  web.get("/leads/board", async (req, res) => {
    const flags = await Leads.flagCount(pool, req.session.broker);
    const lang = langOf(req);
    const { broker } = req.session;
    const manager = isManager(broker);
    const brokerId = manager && req.query.broker ? (req.query.broker === "me" && isAgencyOwner(broker) ? broker.id : String(req.query.broker)) : null;
    const boardStages = Stages.visibleStages(broker.workspace, { includeJunk: true });
    const fetchedCols = await Promise.all(boardStages.map(async (s) => [s, await Leads.listLeads(pool, broker, { stage: s, brokerId, limit: Stages.isClosed(s) ? 10 : 40, offset: 0 })]));
    const fullStages = !broker.workspace || require("../../domain/segments").allows(broker.workspace, "fullLeadStages");
    const cols = fullStages ? fetchedCols : fetchedCols.filter(([s, r]) => s !== "junk" || r.rows.length > 0);
    const open = cols.map(([s]) => s).filter((s) => !Stages.isClosed(s));
    const brokers = manager ? await activeBrokers(pool, broker.agency_id) : [];
    const moved = /^L-\d{4,6}$/.test(String(req.query.moved || "")) ? req.query.moved : null;
    const stageText = (stage) => Stages.stageLabel(stage, lang);
    const count = (result) => `${result.rows.length}${result.more ? "+" : ""}`;
    // The card just moved keeps one view-transition name, so the browser glides it into its new column.
    const card = (l) => {
      const ref = Card.refLabel(l.ref);
      return html`<li class="bcard${ref === moved ? " is-moved" : ""}" data-lead="${ref}" tabindex="0">
      <a class="board-lead" href="${V.leadPath(l)}"><strong>${phoneOrText(Card.displayName(l, lang))}</strong><small dir="ltr">${ref}</small></a>
      <span class="board-next-step">${l.follow_up_status === "open" ? html`${icon("calendar", 14)} ${V.when(l.next_follow_up_at, lang)}` : L(lang, "مفيش خطوة جاية", "No next step")}</span>
      ${assignee(l, lang)}
      <details class="bmove-wrap"><summary>${L(lang, "غيّر المرحلة", "Change stage")}</summary>
      <form method="post" action="${V.leadPath(l, "/stage")}" class="bmove" hx-post="${V.leadPath(l, "/stage")}" hx-target="#board" hx-select="#board" hx-swap="outerHTML transition:true"><input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="version" value="${l.version}"><input type="hidden" name="back" value="board">
        ${brokerId ? html`<input type="hidden" name="board_broker" value="${req.query.broker}">` : ""}
        <select name="stage" aria-label="${L(lang, `انقل ${ref} لمرحلة`, `Move ${ref} to stage`)}">${open.concat("won").map((s) => html`<option value="${s}"${s === l.stage ? html` selected` : ""}>${stageText(s)}</option>`)}</select>${Kit.button({ label: L(lang, "انقل", "Move"), size: "sm" })}</form></details>
    </li>`;
    };
    return page(req, res, {
      title: L(lang, "مراحل الليدز", "Lead board"),
      nav: "leads",
      body: html`<div class="pipeline-workspace">${Kit.pageHeading({ title: L(lang, "مراحل الليدز", "Lead board"), actions: html`${flagButton(flags, lang)}${Kit.button({ href: "/app/leads", label: L(lang, "القايمة", "List"), icon: "leads", variant: "quiet" })}` })}
<div id="board" class="pipeline-board">${moved ? Kit.notice({ tone: "ok", text: html`${L(lang, `${moved} اتنقل.`, `${moved} moved.`)}${req.query.undo ? html` <a href="/app/leads/${moved}">${L(lang, "افتحه للتراجع", "Open it to undo")}</a>` : ""}` }) : ""}
<div class="pipeline-toolbar row">
${manager
  ? html`<form method="get" action="/app/leads/board" class="ui-compact-form board-filter"><select name="broker" data-autosubmit aria-label="${L(lang, "البروكر", "Broker")}"><option value="">${L(lang, "كل الفريق", "Whole team")}</option>${isAgencyOwner(broker) ? html`<option value="me"${req.query.broker === "me" ? html` selected` : ""}>${L(lang, "الليدز بتوعي", "Assigned to me")}</option>` : ""}<option value="none"${brokerId === "none" ? html` selected` : ""}>${L(lang, "مش متسلم", "Unassigned")}</option>${brokers.map((b) => html`<option value="${b.id}"${b.id === brokerId && req.query.broker !== "me" ? html` selected` : ""}>${b.name}</option>`)}</select><noscript>${Kit.button({ label: L(lang, "تطبيق", "Apply") })}</noscript></form>`
  : ""}
${Kit.toggle({ label: L(lang, "إزاي تغيّر المرحلة", "How to move leads"), cls: "board-help", body: html`<p>${L(lang, "اسحب الليد لعمود تاني، أو اختار المرحلة ودوس «انقل». اختار «ما تمّتش» من صفحة الليد واكتب السبب.", "Drag a lead to another column, or choose Change stage and tap Move. Mark Lost from the lead page, where you can enter a reason.")}</p>` })}
</div>
<div class="board-wrap">
  <div class="board-controls">
    <nav class="chipbar pipeline-summary" aria-label="${L(lang, "ملخص المراحل", "Stage summary")}">${cols.map(([stage, result]) => html`<a href="#col-${stage}">${Stages.stageLabel(stage, lang)} <b>${count(result)}</b></a>`)}</nav>
    ${Kit.iconButton({ label: L(lang, "العمود اللي قبله", "Previous column"), cls: "board-nav", data: { "board-step": "-1" }, body: html`<span aria-hidden="true">‹</span>` })}
    ${Kit.iconButton({ label: L(lang, "العمود اللي بعده", "Next column"), cls: "board-nav", data: { "board-step": "1" }, body: html`<span aria-hidden="true">›</span>` })}
  </div>
  <div class="board-cols" data-board>${cols.map(([s, r]) => html`<section class="bcol" id="col-${s}" data-stage="${s}" aria-labelledby="stage-${s}">
    <h2 id="stage-${s}"><span>${stageText(s)}</span><b>${count(r)}</b></h2>
    <ol>${r.rows.map(card)}</ol><p class="board-empty">${L(lang, "مفيش ليدز في المرحلة دي.", "No leads in this stage.")}</p>
  </section>`)}</div>
</div></div></div>`
    });
  });

  const ownerLine = async (lead, broker, lang) => {
    const owner = await UnitOwners.forLead(pool, broker, lead);
    return owner ? html`<p class="muted" data-lead-owner>${icon("home", 14)} ${L(lang, "هو كمان مالك وحدات", "Also a unit owner")}: <a href="/app/owners/${owner.id}">${phoneOrText(owner.name) || ""}</a> (${owner.units.length})</p>` : "";
  };
  const toWhom = (r, lang) => (r.to_role === "owner" ? L(lang, "للمالك", "to the owner") : r.to_role === "team_lead" ? L(lang, "للتيم ليدر", "to the team lead") : L(lang, "للمدير", "to a manager"));
  const flagButton = (n, lang) => (n === null ? "" : Kit.button({ href: "/app/leads/needs-action", label: html`<span class="ui-btn-text">${L(lang, "محتاجين قراري", "Needs my action")}</span> <b>${n}</b>`, icon: "bell", variant: "quiet", data: { "flag-count": n } }));
  // The lead's open requests (one per broker). Anyone who can see them sees them; "Mark done" only for those addressed to them.
  const flagBox = (lead, broker, requests, lang, csrf, path, teamLead = null) => {
    const hasMine = requests.some((r) => r.mine);
    const canHandle = requests.some((r) => !r.mine);
    const who = (r) => `${r.broker_name || ""} · ${toWhom(r, lang)}`;
    return html`${requests.length ? html`<section class="ui-card ui-notice info" data-flag><p><b>${L(lang, "محتاج مساعدة", "Needs help")}</b></p><ul class="stack">${requests.map((r) => html`<li data-request="${r.id}"><p>${r.note} <span class="muted ui-small">· ${who(r)} · ${V.when(r.created_at, lang)}</span></p></li>`)}</ul>${canHandle
      ? html`<form method="post" action="${path}/flag/handle" class="stack"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${lead.version}"><label>${L(lang, "رد (اختياري)", "Reply (optional)")} <input name="reply" maxlength="500"></label>${Kit.button({ label: L(lang, "تم", "Mark done") })}</form>`
      : ""}</section>` : ""}${hasMine || !canEditLead(broker, lead)
      ? ""
      : html`<details class="ui-card ui-options"><summary>${L(lang, "اطلب مساعدة", "Ask for help")}</summary><form method="post" action="${path}/flag" class="stack"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${lead.version}"><label>${L(lang, "اطلب من", "Ask")} <select name="to">${teamLead ? html`<option value="team_lead" selected>${L(lang, "تيم ليدر بتاعي", "My team lead")}</option>` : ""}<option value="manager">${L(lang, "المدير", "A manager")}</option><option value="owner">${L(lang, "المالك", "The owner")}</option></select></label><label>${L(lang, "محتاج إيه؟", "What do you need?")} <textarea name="text" rows="2" maxlength="1000" required></textarea></label>${Kit.button({ label: L(lang, "ابعت", "Send"), variant: "quiet" })}</form></details>`}`;
  };
  // Managers: the leads brokers flagged, oldest first.
  web.get("/leads/needs-action", async (req, res, next) => {
    const { broker } = req.session;
    const rows = await Leads.openFlags(pool, broker);
    if (!rows) return next();
    const lang = langOf(req);
    return page(req, res, {
      title: L(lang, "محتاجين قراري", "Needs my action"),
      nav: "leads",
      body: html`${Kit.pageHeading({ title: `${L(lang, "محتاجين قراري", "Needs my action")} (${rows.length})`, glyph: "bell" })}
${rows.length
  ? html`<ul class="stack" data-flags>${rows.map((r) => html`<li class="ui-card" data-lead="${Card.refLabel(r.ref)}"><p><b>${Card.displayName(r, lang)}</b> ${Kit.tag({ text: Card.refLabel(r.ref) })}</p><p>${r.request_note}</p><p class="muted ui-small">${r.flagged_by_name || ""} · ${toWhom(r, lang)} · ${V.when(r.requested_at, lang)}</p><div class="row">${Kit.button({ href: `${V.leadPath(r)}`, label: L(lang, "افتح الليد", "Open lead"), variant: "quiet" })}</div><form method="post" action="${V.leadPath(r)}/flag/handle" class="row"><input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="version" value="${r.version}"><input name="reply" maxlength="500" placeholder="${L(lang, "رد (اختياري)", "Reply (optional)")}">${Kit.button({ label: L(lang, "تم", "Mark handled") })}</form></li>`)}</ul>`
  : html`<p class="muted">${L(lang, "مفيش حاجة مستنياك.", "Nothing is waiting on you.")}</p>`}`
    });
  });

  // Nudge late clients: the app's calls, reused with the same limits (one per lead per 2 hours; one batch of 100).
  web.post("/leads/nudge-overdue", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    if (!mayNudge(req.session.broker)) return res.sendStatus(403);
    const r = await Leads.nudgeOverdueBrokers(pool, req.session.broker);
    if (r.error) return res.sendStatus(403);
    return res.redirect(303, `/app/leads?tab=overdue&nudged=${r.nudged},${r.skipped},${r.capped ? 1 : 0}`);
  });

  web.post("/leads/distribute-unassigned", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const r = await Leads.distributeUnassigned(pool, req.session.broker);
    if (r.error === "forbidden") return res.sendStatus(403);
    return res.redirect(303, r.error ? "/app/leads?distribute=failed" : `/app/leads?distributed=${r.assigned}${r.refused ? `&refused=${r.refused}` : ""}`);
  });

  web.post("/leads/:ref/nudge", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    if (!mayNudge(req.session.broker)) return res.sendStatus(403);
    const r = await Leads.nudgeLead(pool, req.session.broker, req.params.ref);
    if (r.error === "forbidden") return res.sendStatus(403);
    if (r.error === "not_found") return res.sendStatus(404);
    return res.redirect(303, withParam(backTo(req.body.back_to), "nudge", r.error === "too_many" ? "recent" : r.error ? "none" : "sent"));
  });

  web.post("/leads/bulk-assign", async (req, res) => {
    const { broker } = req.session;
    if (!mayBulkAssign(broker)) return res.sendStatus(403);
    const selected = [].concat(req.body.lead || []);
    const target = req.body.broker;
    if (!selected.length || selected.length > PAGE || typeof target !== "string" || !UUID.test(target)) {
      return res.redirect(303, "/app/leads?bulk=invalid");
    }
    const entries = selected.map((value) => typeof value === "string" && value.match(BULK_LEAD));
    if (entries.some((entry) => !entry || !Card.parseRef(entry[1]) || !Number.isSafeInteger(Number(entry[2]))) ||
        new Set(entries.map((entry) => Card.parseRef(entry[1]))).size !== entries.length) {
      return res.redirect(303, "/app/leads?bulk=invalid");
    }
    let ok = 0;
    for (const [, ref, version] of entries) {
      const result = await Leads.assignLead(pool, broker, Card.parseRef(ref), target, { version: Number(version) });
      if (result.ok || result.unchanged) ok++;
    }
    return res.redirect(303, `/app/leads?bulk=${ok},${entries.length - ok}`);
  });

  web.get("/leads", async (req, res) => {
    const flags = await Leads.flagCount(pool, req.session.broker);
    const lang = langOf(req);
    const { broker } = req.session;
    const manager = isManager(broker);
    const tab = (TABS.includes(req.query.tab) || HOME_TABS.includes(req.query.tab)) && (req.query.tab !== "private" || isAgencyOwner(broker)) && (req.query.tab !== "portal" || manager) ? req.query.tab : req.query.overdue === "1" ? "overdue" : "all";
    const n = Math.max(0, parseInt(req.query.page, 10) || 0);
    const from = String(req.query.from || "");
    const to = String(req.query.to || "");
    const created = from || to ? require("../../services/dashboards").periodInterval({ from, to }) : null;
    if (created?.error) return page(req, res, { title: L(lang, "الليدز", "Leads"), nav: "leads", body: html`<p role="alert">${L(lang, "الفترة غير صحيحة", "Invalid date range")}</p><a href="/app/leads">${L(lang, "مسح الفلاتر", "Clear filters")}</a>` }, 422);
    const f = {
      created,
      upcoming: tab === "upcoming",
      rotation: tab === "rotation",
      afterViewing: tab === "after_viewing",
      q: String(req.query.q || "").slice(0, 80),
      kind: req.query.kind,
      source: req.query.source ? String(req.query.source).slice(0, 60) : null,
      createdBy: UUID.test(String(req.query.createdBy || "")) ? String(req.query.createdBy) : null,
      // "mine" (Today's tiles) narrows to the viewer's own leads for a manager and a team lead too.
      brokerId: req.query.mine === "1" ? broker.id : manager ? (req.query.broker === "me" && isAgencyOwner(broker) ? broker.id : req.query.broker)
        // A team lead narrows to one broker of theirs (the list stays inside their scope).
        : require("../../lib/authz").isTeamLead(broker) ? req.query.broker : null,
      teamLeadId: req.query.team === "members" && require("../../lib/authz").isTeamLead(broker) ? "members" : manager && UUID.test(String(req.query.team || "")) ? String(req.query.team) : null,
      mine: req.query.mine === "1",
      // Today's tiles: the same predicate as their number (uncontacted new leads, today's showings, any kind of follow-up).
      queue: ["uncontacted", "unassigned", "delayed-first-contact", "waiting-over-1h", "new-under-1h", "stuck", "viewings-tomorrow"].includes(req.query.queue) ? req.query.queue : undefined,
      followKind: req.query.fu === "viewing" ? "viewing" : undefined,
      anyKind: req.query.anyKind === "1",
      stage: Stages.STAGES.includes(tab) ? tab : null,
      dueToday: tab === "due_today",
      overdue: tab === "overdue",
      ...(HOME_TABS.includes(tab) ? Leads.HOME_CALL_TABS[tab] : {}),
      noNextStep: tab === "no_next_step",
      noAnswer: tab === "no_answer",
      private: tab === "private",
      limit: PAGE,
      offset: n * PAGE
    };
    if (ReadCaps.answerTooDeep(res, broker, f.offset, 10000, lang)) return;
    const seeAll = await require("../../services/leadScope").open(pool, broker); // brokers see every lead: offer "mine only"
    const { rows, more } = tab === "portal" ? { rows: [], more: false } : await Leads.listLeads(pool, broker, f);
    // "Nudge all" skips you, so it shows only when someone else holds a late follow-up (on any page).
    const othersLate = tab === "overdue" && mayNudge(broker) && rows.length > 1
      && (await Leads.queueByBroker(pool, broker, { queue: "overdue" })).byBroker.some((b) => b.id !== "none" && b.id !== broker.id);
    if (!(await ReadCaps.allowListRows(res, pool, broker, "leads", rows.length, lang, rows.map((r) => r.id)))) return;
    const portalHtml = tab === "portal" ? await Portal.panel(pool, broker, lang, { notice: Portal.noticeFor(lang, req.query) }) : "";
    const pipe = manager ? await Leads.pipeline(pool, broker) : null;
    const visibleStages = Stages.visibleStages(broker.workspace, { includeJunk: (pipe?.stages?.junk || 0) > 0 || tab === "junk" });
    const brokers = manager ? await activeBrokers(pool, broker.agency_id) : [];
    const lateByBroker = new Map(tab === "overdue" && pipe ? pipe.overdue.map(o => [o.broker_id, o.n]) : []);
    const lateCount = id => lateByBroker.has(id) ? " · " + lateByBroker.get(id) + L(lang, " متأخر", " late") : "";
    const counters = tab === "portal" ? null : await Leads.countTabs(pool, broker,
      // The same filters as the tiles' links keep, so a tile's number is what it opens.
      { created, q: f.q, kind: f.kind, source: f.source, createdBy: f.createdBy, brokerId: f.brokerId, teamLeadId: f.teamLeadId, mine: f.mine, queue: ["uncontacted", "unassigned", "delayed-first-contact", "waiting-over-1h", "new-under-1h", "stuck", "viewings-tomorrow"].includes(req.query.queue) ? req.query.queue : undefined },
      Object.fromEntries(Object.entries({ overdue: { overdue: true }, due_today: { dueToday: true }, no_answer: { noAnswer: true } }).map(([k, v]) => [k, { ...v, anyKind: f.anyKind, followKind: f.followKind }])));
    const unassigned = mayBulkAssign(broker) && tab !== "portal" ? (await Leads.listLeads(pool, broker, { queue: "unassigned", countOnly: true })).total : 0;
    const bulk = rows.length > 0 && mayBulkAssign(broker);
    const targets = bulk ? (manager ? brokers : (await activeBrokers(pool, broker.agency_id))
      .filter((person) => person.id === broker.id || person.team_lead_id === broker.id)) : [];
    const outcome = /^(\d{1,2}),(\d{1,2})$/.exec(String(req.query.bulk || ""));
    const allSources = await Leads.distinctSources(pool, broker.agency_id);
    const builtInSources = new Set(Stages.SOURCES.map(([enName]) => enName));
    const extraSources = allSources.filter((s) => !builtInSources.has(s));
    const creators = await Leads.creatorsFor(pool, broker.agency_id);
    const table = req.query.view === "table";
    const qs = (over) => {
      const p = new URLSearchParams();
      const all = { tab, from, to, q: f.q, kind: req.query.kind || "", source: f.source || "", createdBy: f.createdBy || "", broker: manager ? req.query.broker || "" : "", mine: f.mine ? "1" : "", team: f.teamLeadId || "", queue: f.queue || "", fu: f.followKind || "", view: table ? "table" : "", anyKind: f.anyKind ? "1" : "", ...over };
      for (const [k, v] of Object.entries(all)) if (v !== "" && v !== null && v !== undefined && !(k === "tab" && v === "all")) p.set(k, v);
      const s = p.toString();
      return `/app/leads${s ? `?${s}` : ""}`;
    };
    const extraLabels = {
      calls_today: L(lang, "مكالمات النهارده", "Calls today"),
      overdue_calls: L(lang, "مكالمات متأخرة", "Overdue calls"),
      viewings_today: L(lang, "معاينات النهارده", "Today’s showings"),
      overdue_viewings: L(lang, "معاينات متأخرة", "Overdue showings"),
      upcoming: L(lang, "متابعات جاية", "Upcoming"),
      rotation: L(lang, "توزيع بالدور", "Rotation"),
      after_viewing: L(lang, "بعد المعاينة", "After showing"),
      hot: L(lang, "ليدز مهتمين جداً", "Hot clients")
    };
    const tabLabel = (t) => extraLabels[t] || (
      t === "all" ? L(lang, "الكل", "All") : t === "due_today" ? L(lang, "النهارده", "Due today") : t === "overdue" ? L(lang, "متأخرة", "Overdue") : t === "no_answer" ? L(lang, "ما ردوش", "No answer") : t === "no_next_step" ? L(lang, "من غير خطوة جاية", "No next step") : t === "private" ? L(lang, "VIP", "VIP") : t === "portal" ? L(lang, "استفسارات المواقع", "Incoming") : Stages.stageLabel(t, lang));
    return page(req, res, {
      title: L(lang, "الليدز", "Leads"),
      nav: "leads",
      body: html`<div class="lead-workspace" data-leads-live>${Kit.pageHeading({ title: L(lang, "الليدز", "Leads"), actions: html`${flagButton(flags, lang)}${Kit.button({ href: "/app/leads/board", label: html`<span class="ui-btn-text" aria-hidden="true">${L(lang, "اللوحة", "Board")}</span>`, icon: "board", variant: "quiet", attrs: { "aria-label": L(lang, "مراحل الليدز", "Lead board") } })}${Kit.button({ href: "/app/leads/import", label: html`<span class="ui-btn-text" aria-hidden="true">${L(lang, "استيراد", "Import")}</span>`, icon: "import", variant: "quiet", attrs: { "aria-label": L(lang, "استيراد من ملف", "Import a file") } })}${Kit.button({ href: "/app/leads/new", label: L(lang, "ليد جديد", "New lead"), icon: "plus" })}` })}
<p class="ui-card ui-notice info" data-leads-live-note hidden role="status">${L(lang, "فيه تحديثات جديدة على الليدز.", "Leads updated.")} <a href="${qs({})}">${L(lang, "حدّث القايمة", "Refresh")}</a></p>
${/^L-\d{4,6}$/.test(String(req.query.erased || "")) ? Kit.notice({ tone: "info", text: L(lang, `الليد ${req.query.erased} اتمسح نهائياً.`, `Client ${req.query.erased} was erased for good.`) }) : ""}
${outcome ? Kit.notice({ tone: outcome[2] === "0" ? "ok" : "warn", text: L(lang, `اتحدّث ${outcome[1]}، ومقدرناش نحدّث ${outcome[2]}.`, `${outcome[1]} processed, ${outcome[2]} could not be updated.`) }) : req.query.bulk === "invalid" ? Kit.notice({ tone: "warn", text: L(lang, "اختار ليدز وبروكر من القايمة.", "Select leads and an assignee from the list.") }) : ""}
${coachTip("leadSwipe", broker, lang)}${listNotice(req.query, lang)}
${created ? html`<p class="row" data-created-range>${L(lang, "ليدز جديدة", "New leads")} <bdi dir="ltr">${Stages.cairoDay(created.since)} – ${Stages.cairoDay(new Date(created.until.getTime() - 1))}</bdi> <a href="${qs({ from: "", to: "" })}">${L(lang, "إلغاء الفترة", "Clear dates")}</a></p>` : ""}
${f.queue ? html`<p class="row" data-active-queue>${({
  "waiting-over-1h": L(lang, "ليدز مستنية رد أكتر من ساعة", "Waiting over an hour for first contact"),
  "delayed-first-contact": L(lang, "ليدز متسلمة من غير تواصل لأكتر من ٢٤ ساعة", "Assigned leads awaiting first contact for over 24 hours"),
  unassigned: L(lang, "من غير بروكر", "Unassigned"),
  "new-under-1h": L(lang, "ليدز جديدة مستنية أول تواصل", "New leads to contact"),
  stuck: L(lang, "ليدز متابعتها واقفة", "Stuck leads"),
  "viewings-tomorrow": L(lang, "معاينات بكرة", "Showings tomorrow")
})[f.queue] || L(lang, "ليدز جديدة من غير تواصل", "New leads not contacted")} <a href="${qs({ queue: "" })}">${L(lang, "إلغاء الفلتر", "Clear filter")}</a></p>` : ""}
<div class="lead-queues">
${counters || pipe ? html`<nav class="special-cards lead-queue-filters"${counters ? html` data-counters` : ""} aria-label="${L(lang, "فلاتر الليدز", "Lead queues")}">
${counters ? html`
  <a class="scard${tab === "overdue" ? " on" : ""}" data-counter="overdue" href="${qs({ tab: "overdue", page: "" })}"><span>${icon("bell", 16)} ${L(lang, "متأخرين", "Late")}</span><b>${counters.overdue}</b></a>
  <a class="scard${tab === "due_today" ? " on" : ""}" data-counter="due_today" href="${qs({ tab: "due_today", page: "" })}"><span>${icon("calendar", 16)} ${L(lang, "النهارده", "Due today")}</span><b>${counters.due_today}</b></a>
  <a class="scard${tab === "no_answer" ? " on" : ""}" data-counter="no_answer" href="${qs({ tab: "no_answer", page: "" })}"><span>${icon("phone", 16)} ${L(lang, "ما ردوش", "No answer")}</span><b>${counters.no_answer}</b></a>` : ""}
${pipe && isAgencyOwner(broker) ? html`<a class="scard vip${tab === "private" ? " on" : ""}" href="${qs({ tab: "private", page: "" })}"${tab === "private" ? html` aria-current="page"` : ""}><span>${icon("star", 16)} ${L(lang, "VIP", "VIP")}</span><b>${pipe.vip}</b></a>` : ""}
${pipe && manager ? html`<a class="scard portal${tab === "portal" ? " on" : ""}" href="${qs({ tab: "portal", page: "" })}"${tab === "portal" ? html` aria-current="page"` : ""}><span>${icon("inbox", 16)} ${L(lang, "استفسارات المواقع", "Incoming")}</span><b>${pipe.portal}</b></a>` : ""}
</nav>` : ""}
${othersLate ? html`<form method="post" action="/app/leads/nudge-overdue" data-confirm="${L(lang, "هيتبعت تنبيه لكل بروكر عنده متابعات متأخرة.", "Each broker with overdue follow-ups gets one nudge.")}">${Kit.button({ label: L(lang, "نبّه الكل", "Nudge all"), variant: "quiet", data: { "nudge-all": true } })}</form>` : ""}
${unassigned > 1 ? html`<form method="post" action="/app/leads/distribute-unassigned" data-confirm="${L(lang, `هيتوزعوا ${Math.min(unassigned, Leads.DISTRIBUTE_BATCH)} ليد على البروكرز بالتساوي، وكل بروكر هيوصله إشعار واحد.`, `${Math.min(unassigned, Leads.DISTRIBUTE_BATCH)} leads will be spread evenly across brokers. Each broker gets one notification.`)}">${Kit.button({ label: L(lang, `وزّع بالتساوي (${unassigned} من غير بروكر)`, `Distribute evenly (${unassigned} unassigned)`), variant: "quiet", data: { distribute: true } })}</form>` : ""}
</div>
${tab === "portal" ? "" : html`<form method="get" action="/app/leads" class="workspace-filterbar">
  ${created ? html`<input type="hidden" name="from" value="${from}"><input type="hidden" name="to" value="${to}">` : ""}
  ${f.queue ? html`<input type="hidden" name="queue" value="${f.queue}">` : ""}
  ${f.teamLeadId ? html`<input type="hidden" name="team" value="${f.teamLeadId}">` : ""}
  <input type="hidden" name="tab" value="${tab}">${table ? html`<input type="hidden" name="view" value="table">` : ""}
  ${workspaceSearch({ id: "lead-q", action: "/app/leads", lang, value: f.q, label: L(lang, "بحث في الليدز", "Search leads"), placeholder: L(lang, "اسم، رقم أو L-0042", "Name, phone or L-0042") })}
  ${workspaceFilters({ active: [req.query.kind, f.source, f.createdBy, f.mine, manager && req.query.broker].filter(Boolean).length, lang, body: html`
  <div class="grid two">
  <label><span>${L(lang, "النوع", "Type")}</span><select name="kind" aria-label="${L(lang, "النوع", "Type")}"><option value="">${L(lang, "كل الأنواع", "All types")}</option>${Stages.KINDS.map((k) => html`<option value="${k}"${req.query.kind === k ? html` selected` : ""}>${Stages.kindLabel(k, lang)}</option>`)}</select></label>
  <label><span>${L(lang, "المصدر", "Source")}</span><select name="source" aria-label="${L(lang, "المصدر", "Source")}"><option value="">${L(lang, "كل المصادر", "All sources")}</option>${f.source === "—" ? html`<option value="—" selected>${L(lang, "من غير مصدر", "No source")}</option>` : ""}${Stages.SOURCES.map(([en]) => html`<option value="${en}"${f.source === en ? html` selected` : ""}>${Stages.sourceLabel(en, lang)}</option>`)}${extraSources.map((x) => html`<option value="${x}"${f.source === x ? html` selected` : ""}>${Stages.sourceLabel(x, lang)}</option>`)}</select></label>
  <label><span>${L(lang, "أضافه", "Added by")}</span><select name="createdBy" aria-label="${L(lang, "أضافه", "Added by")}"><option value="">${L(lang, "أي حد ضافه", "Added by anyone")}</option>${creators.map((c) => html`<option value="${c.id}"${f.createdBy === c.id ? html` selected` : ""}>${c.name}</option>`)}</select></label>
  ${manager
    ? html`<label><span>${L(lang, "البروكر", "Broker")}</span><select name="broker" aria-label="${L(lang, "البروكر", "Broker")}"><option value="">${L(lang, "كل البروكرز", "All brokers")}</option>${isAgencyOwner(broker) ? html`<option value="me"${req.query.broker === "me" ? html` selected` : ""}>${L(lang, "الليدز بتوعي", "Assigned to me")}${lateCount(broker.id)}</option>` : ""}<option value="none"${req.query.broker === "none" ? html` selected` : ""}>${L(lang, "مش متسلم", "Unassigned")}${lateCount(null)}</option>${brokers.map((b) => html`<option value="${b.id}"${req.query.broker === b.id ? html` selected` : ""}>${b.name}${lateCount(b.id)}</option>`)}</select></label>`
    : seeAll
    ? html`<label class="row"><input type="checkbox" name="mine" value="1"${f.mine ? html` checked` : ""}> ${L(lang, "الليدز بتوعي بس", "Assigned to me only")}</label>`
    : ""}
  </div>
  <div class="row sheet-actions">${Kit.button({ label: L(lang, "تطبيق", "Apply") })}${Kit.button({ href: "/app/leads", label: L(lang, "مسح", "Clear"), variant: "quiet" })}</div>` })}
</form>`}
${tab === "portal" ? "" : html`<ul class="chipbar ui-filter-links"${pipe ? html` id="pipeline"` : ""} aria-label="${L(lang, "المراحل", "Stages")}">${(HOME_TABS.includes(tab) ? [...HOME_TABS, ...TABS] : TABS).filter((t) => t !== "private" && t !== "portal" && !(counters && ["due_today", "overdue", "no_answer"].includes(t)) && !(Stages.STAGES.includes(t) && !visibleStages.includes(t))).map((t) => html`<li${Stages.STAGES.includes(t) ? html` data-stage="${t}"` : ""}><a href="${qs({ tab: t, page: "" })}"${t === tab ? html` aria-current="page"` : ""}>${Stages.TAB_ICONS[t] ? `${Stages.TAB_ICONS[t]} ` : ""}${tabLabel(t)}${pipe && Stages.STAGES.includes(t) ? html` <b>${pipe.stages[t]}</b>` : ""}</a></li>`)}</ul>`}

${tab === "portal" ? portalHtml : rows.length
  ? html`<nav class="ui-seg" aria-label="${L(lang, "طريقة العرض", "View")}"><a href="${qs({ view: "", page: "" })}"${table ? "" : html` aria-current="page"`}>${L(lang, "كروت", "Cards")}</a><a href="${qs({ view: "table", page: "" })}"${table ? html` aria-current="page"` : ""}>${L(lang, "جدول", "Table")}</a></nav>
${table
  ? html`<div class="ui-table-wrap ui-tall ui-mt"><table class="ui-table" data-leads-table><thead><tr><th scope="col">${L(lang, "الاسم", "Name")}</th><th scope="col">${L(lang, "المرحلة", "Stage")}</th><th scope="col">${L(lang, "الخطوة الجاية", "Next step")}</th><th scope="col">${L(lang, "البروكر المسؤول", "Assignee")}</th><th scope="col"><span class="sr-only">${L(lang, "إجراءات", "Actions")}</span></th></tr></thead><tbody>${rows.map((r) => V.leadTableRow(r, lang, { backTo: qs({ page: n || "" }), canNudge: mayNudge(broker) && r.assigned_broker_id !== broker.id, selectable: bulk && canReassignLead(broker, r, broker.id, broker.id, true) }))}</tbody></table></div>`
  : html`<ol class="results">${rows.map((r) => V.leadRow(r, lang, { manager, backTo: qs({ page: n || "" }), canNudge: mayNudge(broker) && r.assigned_broker_id !== broker.id, selectable: bulk && canReassignLead(broker, r, broker.id, broker.id, true) }))}</ol>`}
${bulk ? html`<form method="post" action="/app/leads/bulk-assign" id="lead-bulk" class="bulkbar lead-bulk"><label>${L(lang, "تسليم الليدز المختارين", "Assign selected leads")} <select name="broker" required><option value="" disabled selected>${L(lang, "اختار بروكر", "Choose a broker")}</option>${targets.map((person) => html`<option value="${person.id}">${V.brokerLabel(person, lang)}</option>`)}</select></label>${Kit.button({ label: L(lang, "سلّم", "Assign"), variant: "quiet" })}</form>` : ""}
<p class="row between">${n > 0 ? html`${Kit.button({ href: `${qs({ page: n - 1 })}`, label: L(lang, "السابق", "Previous"), variant: "quiet" })}` : html`<span></span>`} ${more ? html`${Kit.button({ href: `${qs({ page: n + 1 })}`, label: L(lang, "التالي", "Next"), variant: "quiet" })}` : ""}</p>`
  : guidedEmpty(n > 0 ? {
      symbol: "leads", title: L(lang, "الصفحة دي فاضية", "This page is empty"),
      text: L(lang, "ارجع لأول صفحة بنفس الفلاتر.", "Return to the first page with the same filters."),
      href: qs({ page: "" }), label: L(lang, "أول صفحة", "First page")
    } : created || f.q || f.queue || f.brokerId || f.teamLeadId || f.kind || f.source || f.createdBy || f.mine || tab !== "all" ? {
      symbol: "funnel", title: L(lang, "مفيش ليدز بالشروط دي.", "No leads match."),
      text: L(lang, "غيّر الفلاتر أو ارجع لكل الليدز.", "Change the filters or return to all leads."),
      href: table ? "/app/leads?view=table" : "/app/leads", label: L(lang, "مسح الفلاتر", "Clear filters"), refresh: L(lang, "تحديث النتائج", "Refresh results")
    } : {
      symbol: "leads", title: L(lang, "ابدأ بأول ليد", "Start with your first lead"),
      text: L(lang, "ضيف بيانات الليد هنا، وبعدها حدّد ميعاد المتابعة.", "Add the client's details here, then set a follow-up time."),
      href: "/app/leads/new", label: L(lang, "ليد جديد", "New lead"), more: sampleLink(broker, lang)
    })}</div>
${assets ? html`<script src="${assets.url("coldcalls.js")}" defer></script>` : ""}`
    });
  });

  web.get("/leads/stream", (req, res) => {
    const { broker } = req.session;
    const LiveEvents = require("../../lib/liveEvents");
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" });
    res.write("event: connected\ndata: {}\n\n");
    if (typeof res.flushHeaders === "function") res.flushHeaders();
    const unsub = LiveEvents.subscribe(pool, broker.agency_id, "lead", async (evt) => {
      try {
        if (!evt.id) return;
        const lead = await Leads.getLead(pool, broker, evt.id);
        if (!lead) return;
        res.write(`event: lead\ndata: ${JSON.stringify({ id: lead.id, ref: Card.refLabel(lead.ref), stage: lead.stage, version: lead.version })}\n\n`);
      } catch {}
    });
    const ping = setInterval(() => { if (!res.writableEnded) res.write(": keepalive\n\n"); }, 25000);
    if (typeof ping.unref === "function") ping.unref();
    const forget = LiveEvents.trackStream(res);
    req.on("close", () => { clearInterval(ping); unsub(); forget(); });
  });

  /* ------------------------------------------------------------------ */
  /* Add                                                                 */
  /* ------------------------------------------------------------------ */

  const formPage = async (req, res, opts = {}, status = 200) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const brokers = isManager(broker) && !isSoloOwner(broker) ? await activeBrokers(pool, broker.agency_id) : null;
    const extraSources = await IntakeUrls.sourcesFor(pool, broker.agency_id);
    const campaigns = await Campaigns.pickList(pool, broker.agency_id);
    return page(req, res, { title: L(lang, "ليد جديد", "New lead"), nav: "leads", body: html`<div class="ui-form-col wide">${pageHeading({ title: L(lang, "ليد جديد", "New lead") })}${V.leadForm({ lang, csrf: req.session.csrf, brokers, extraSources, campaigns, ...opts })}` }, status);
  };

  /** Prefill from shared or pasted text: the numbers written in it, no AI. */
  const prefill = (text) => {
    const phones = Intake.findPhones(text);
    return { message: text, phone1: phones[0] ? Phone.displayPhone(phones[0]) : "", phone2: phones[1] ? Phone.displayPhone(phones[1]) : "" };
  };

  web.get("/leads/new", async (req, res) => {
    // From the review list: its text is the message; saving the lead takes the item off the list.
    if (req.query.review) {
      const item = await ReviewList.get(pool, req.session.broker, String(req.query.review));
      if (!item) return res.redirect(303, "/app/review?error=not_found");
      return formPage(req, res, { values: { ...prefill(item.text), review_item: item.id } });
    }
    // From an owner's profile: the name and phone are filled here, so neither travels in the address.
    const { broker } = req.session;
    if (req.query.owner && !require("../../lib/authz").isDataEntry(broker)) {
      const owner = await UnitOwners.getFor(pool, broker, String(req.query.owner));
      const phone = owner?.phones?.[0];
      if (phone && (await require("../../lib/readCaps").takeOwnerPhones(pool, broker, 1, { channel: "web", ref: owner.code || null, once: owner.id })).allowed) {
        return formPage(req, res, { values: { name: owner.name || "", phone1: Phone.displayPhone(`+${phone}`) } });
      }
    }
    // Wow 2: "Save as client request" from a search with no results carries the search here.
    const filters = req.query.request ? SearchLink.decodeFilters(String(req.query.request)) : null;
    if (filters && Q.hasAnyFilter({ filters })) {
      const lang = langOf(req);
      return formPage(req, res, {
        values: { request: String(req.query.request), kind: filters.listing_type === "rent" ? "tenant" : "buyer" },
        notice: `${L(lang, "الطلب اللي هيتحفظ لليد ده:", "The request saved for this client:")} ${Card.requestSummary(filters, lang)}`
      });
    }
    return formPage(req, res, { values: req.query.text ? prefill(String(req.query.text).slice(0, 4000)) : {} });
  });

  // Web share target (Android: "Share to WehdatHub"): the shared text opens the add form, nothing is saved yet.
  web.get("/share", (req, res) => {
    const text = [req.query.title, req.query.text, req.query.url].filter(Boolean).join("\n").slice(0, 4000);
    return formPage(req, res, { values: prefill(text), notice: L(langOf(req), "الرسالة اللي شاركتها. راجع البيانات واحفظ.", "The message you shared. Check the details and save.") });
  });

  web.post("/leads/check", async (req, res) => res.type("html").send(String(await duplicateNotice(pool, req.session.broker, req.body, langOf(req)))));

  const requestCriteriaOf = (b = {}) => {
    const raw = b.request_type;
    const arr = Array.isArray(raw) ? raw.filter(Boolean) : (raw ? [raw] : []);
    return { place: b.request_place, type: arr[0] || "", ...(arr.length > 1 ? { types: arr } : {}), budget: b.request_budget, currency: b.request_currency, bedrooms_min: b.request_bedrooms_min, bedrooms_max: b.request_bedrooms_max };
  };
  const missingAlertMsg = (missing, lang) => {
    if (missing.includes("location")) return L(lang, "اختار الكمبوند أو المنطقة الفرعية عشان نفعّل التنبيهات.", "Choose a compound or subarea to turn on alerts.");
    if (missing.includes("budget")) return L(lang, "حدّد أقصى ميزانية عشان نبلغك بالوحدات المناسبة.", "Set a maximum budget to get notified of matching units.");
    if (missing.includes("property_type")) return L(lang, "اختار نوع الوحدة عشان نفعّل التنبيهات.", "Pick at least one unit type to turn on alerts.");
    if (missing.includes("listing_type")) return L(lang, "حدّد بيع أو إيجار عشان نفعّل التنبيهات.", "Choose buy or rent to turn on alerts.");
    return L(lang, "التنبيهات واقفة لحد ما تكمل المطلوب.", "Alerts off until required details are set.");
  };

  web.post("/leads/request-preview", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const b = req.body || {};
    const kind = Stages.KINDS.includes(b.kind) ? b.kind : "buyer";
    const { filters, error } = LeadRequests.captureFilters(requestCriteriaOf(b), kind, b.request);
    if (error) return res.type("html").send(String(html`<p class="ui-form-hint">${L(lang, "راجع مكان الوحدة أو الميزانية — حفظ الليد لسه شغال عادي.", "Check the location or budget — saving the lead still works normally.")}</p>`));
    if (!filters) return res.type("html").send("");
    const Fx = require("../../services/fx");
    const [matches, fxStatus] = await Promise.all([
      LeadRequests.currentMatches(pool, broker.agency_id, filters, { limit: 1 }),
      Fx.loadRateStatus(pool, broker.agency_id)
    ]);
    const elig = LeadRequests.alertEligibility(filters);
    const fxNote = filters.currency && filters.currency !== "EGP" && fxStatus.usingDefault.includes(filters.currency)
      ? L(lang, ` · السعر بيتحسب على الافتراضي (55) لحد ما الإدارة تحدّثه`, ` · Calculated at default rate (55) until updated`)
      : "";
    const status = elig.ok
      ? L(lang, "التنبيهات هتشتغل على الطلب ده", "Alerts will turn on for this request")
      : missingAlertMsg(elig.missing, lang);
    return res.type("html").send(String(html`<p class="ui-form-hint">${Card.requestSummary(filters, lang)} · <strong>${matches.total}</strong> ${L(lang, "وحدة مناسبة دلوقتي", "matching now")}${fxNote}<br>${status}</p>`));
  });

  // Fill from the message or a voice note: one lead_extraction call; the form keeps what the AI left empty.
  web.post("/leads/extract", upload, async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const brokers = isManager(broker) && !isSoloOwner(broker) ? await activeBrokers(pool, broker.agency_id) : null;
    const values = { ...req.body };
    const campaigns = await Campaigns.pickList(pool, broker.agency_id);
    const send = (opts) => res.type("html").send(String(V.leadForm({ lang, csrf: req.session.csrf, brokers, values, campaigns, ...opts })));
    const text = String(req.body.message || "").trim();
    const voice = ((req.files && req.files.voice) || []).map((f) => ({ base64: f.buffer.toString("base64"), mimeType: f.mimetype.split(";")[0] }))[0] || null;
    if (!text && !voice) return send({ error: L(lang, "حط رسالة الليد هنا أو سجّل فويس الأول.", "Paste the client's message or record a voice note first.") });
    const gate = await RateLimit.hit(pool, `lead_extract:broker:${broker.id}`, RateLimit.LIMITS.extractBroker);
    if (!gate.allowed) return send({ error: L(lang, "استخدمت الملء التلقائي كتير. حاول بعد شوية.", "Too many fills; try again in a few minutes.") });
    try {
      const LeadIntake = require("../../lib/leadIntake");
      const ex = await LeadIntake.extractLead(AI, { text, voice, lang, ctx: { pool, broker } });
      const phones = ex.phones.map((p) => Phone.toE164(p)).filter(Boolean);
      const fallback = phones.length ? phones : Intake.findPhones(text);
      if (ex.name && !values.name) values.name = ex.name;
      fallback.slice(0, 3).forEach((p, i) => {
        if (!values[`phone${i + 1}`]) values[`phone${i + 1}`] = Phone.displayPhone(p);
      });
      if (ex.kind) values.kind = ex.kind;
      if (ex.source && !values.source) {
        const known = Stages.SOURCES.find(([en, ar]) => [en.toLowerCase(), ar].includes(ex.source.toLowerCase()));
        values.source = known ? known[0] : ex.source;
      }
      const suggestion = !values.request && !values.request_place && !values.request_type && !values.request_budget && !values.request_bedrooms_min && !values.request_bedrooms_max
        ? LeadRequests.captureSuggestion(ex.request, values.kind || "buyer", lang) : null;
      if (suggestion) {
        Object.assign(values, { request_place: suggestion.place, request_type: suggestion.types || suggestion.type, request_budget: suggestion.budget, request_currency: suggestion.currency, request_bedrooms_min: suggestion.bedrooms_min, request_bedrooms_max: suggestion.bedrooms_max });
      }
      if (ex.note && !values.notes) values.notes = [ex.note, ex.request ? `${Card.requestSummary(ex.request, lang)}` : ""].filter(Boolean).join("\n");
      else if (ex.request && !values.notes) values.notes = `${Card.requestSummary(ex.request, lang)}`;
      logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "web_lead_extract", metadata: { voice: Boolean(voice), text: Boolean(text) } });
      return send({ notice: L(lang, "اتملت من الرسالة. راجعها قبل الحفظ.", "Filled from the message. Check before saving."), duplicate: await duplicateNotice(pool, broker, values, lang) });
    } catch (err) {
      console.warn("Web lead extraction failed:", err.message);
      return send({ error: L(lang, "مش قادر أقرا الرسالة دلوقتي. املأ الخانات بإيدك.", "Couldn't read the message right now. Fill the fields in yourself.") });
    }
  });

  web.post("/leads/new", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lang = langOf(req);
    const { broker } = req.session;
    const values = { ...req.body };
    const r = await Leads.captureLead(pool, broker, {
      ...inputOf(req.body, isManager(broker), isSoloOwner(broker)),
      requestToken: values.request,
      requestCriteria: requestCriteriaOf(values)
    }, { keepLeadOnRequestError: true });
    if (["created", "merged", "colleague"].includes(r.outcome)) await ReviewList.markSaved(pool, broker, req.body.review_item, "lead", r.outcome === "colleague" ? null : r.lead.ref);
    const warning = r.requestError ? "&requestWarning=1" : "";
    if (r.outcome === "created") return res.redirect(303, `${V.leadPath(r.lead)}?saved=1${warning}`);
    if (r.outcome === "merged") return res.redirect(303, `${V.leadPath(r.lead)}?known=1${r.wasClosed ? "&closed=1" : ""}${warning}`);
    if (r.outcome === "colleague") {
      return formPage(req, res, { values: {}, notice: L(lang, "الليد ده متسجل مع زميل. مديرك اتبلّغ وهو هيقرر.", "This client is already registered with a colleague. Your manager has been told and will decide.") }, 409);
    }
    if (r.outcome === "erased_before") {
      return formPage(req, res, { values, erased: true, error: L(lang, "الليد ده طلب قبل كده إن بياناته تتمسح. احفظه بس لو هو اللي كلمك تاني (علّم تحت).", "This client asked earlier for their data to be deleted. Save only if they contacted you again (tick below).") }, 409);
    }
    const why = {
      request_invalid: L(lang, "راجع مكان الوحدة ونوعها والميزانية. اكتب الميزانية بالأرقام.", "Check the location, unit type and budget. Enter the budget in digits."),
      phone_required: L(lang, "الموبايل مطلوب.", "A phone number is required."),
      phone_invalid: L(lang, "رقم مش مظبوط.", "A phone number isn't valid."),
      too_many_phones: L(lang, "3 أرقام بالكتير.", "At most 3 numbers."),
      name_too_long: L(lang, "الاسم طويل: 60 حرف بالكتير.", "The name is too long: 60 characters at most."),
      notes_too_long: L(lang, "الملاحظات طويلة: 1000 حرف بالكتير.", "The notes are too long: 1,000 characters at most."),
      lawful_basis: L(lang, "اختار سبب حفظ الرقم (إذن الليد).", "Choose the lawful basis."),
      assignee: L(lang, "البروكر مش موجود.", "Unknown broker."),
      assignee_away: L(lang, "البروكر ده في إجازة ومش بياخد ليدز جديدة.", "This broker is away and takes no new leads."),
      kind: L(lang, "النوع مش معروف.", "Unknown type.")
    }[r.error] || ErrorText.ofOrGeneric(r.error, lang);
    return formPage(req, res, { values, error: `${why}` }, 422);
  });

  /* ------------------------------------------------------------------ */
  /* The lead page                                                       */
  /* ------------------------------------------------------------------ */

  /** The merge form's choices, only for a real conflict: who keeps the client and which follow-up stays. */
  function mergeChoices({ keep, drop, conflicts }, lang) {
    const group = (name, legend, text) => html`<fieldset class="row"><legend class="muted">${legend}</legend>${[["keep", keep], ["drop", drop]].map(([value, record]) => html`<label><input type="radio" name="${name}" value="${value}" required> <bdi>${record.ref}</bdi> · ${text(record)}</label>`)}</fieldset>`;
    return html`<input type="hidden" name="keepVersion" value="${keep.version}"><input type="hidden" name="dropVersion" value="${drop.version}">
    ${conflicts.includes("assignee") ? group("assigneeChoice", L(lang, "مين هيمسك الليد؟", "Who keeps the client?"), (r) => r.assignedBrokerName || "—") : ""}
    ${conflicts.includes("follow_up") ? group("followUpChoice", L(lang, "أنهي متابعة تفضل؟", "Which follow-up stays?"), (r) => html`${r.followUpKind === "viewing" ? L(lang, "معاينة", "Showing") : L(lang, "مكالمة", "Call")} · ${V.when(r.nextFollowUpAt, lang)}`) : ""}`;
  }

  async function leadPage(req, res, lead, { notice = null, noticeTone = "info", status = 200, undoEvent = null, draft = null, mergeWith = null, liveDeal = false } = {}) {
    const lang = langOf(req);
    const { broker } = req.session;
    const manager = isManager(broker);
    // A read-only viewer gets no write forms (the server refuses them anyway).
    const canAct = canEditLead(broker, lead) || canCollaborateLead(broker, lead);
    const beforeId = /^\d+$/.test(String(req.query.before || "")) ? req.query.before : null;
    const tl = await Leads.timeline(pool, broker, lead.id, { beforeId });
    const [requests, offers] = await Promise.all([LeadRequests.listRequests(pool, broker, lead), LeadOffers.list(pool, broker, lead)]);
    for (const r of requests) r.matches = await LeadRequests.currentMatches(pool, broker.agency_id, r.filters, { limit: 3, searchId: r.id });
    const refused = requests.some((r) => r.matches.rows.length) ? await require("../../services/refusals").forLead(pool, broker.agency_id, lead.id) : [];
    const brokers = manager ? await activeBrokers(pool, broker.agency_id) : [];
    const viewing = await Viewings.latestFor(pool, broker.agency_id, lead.id);
    const showingAt = await Leads.openShowingAt(pool, broker.agency_id, lead.id);
    const handoverEvent = tl ? tl.rows.find((e) => !e.undone_at && e.kind === "assigned" && e.data?.handover_note) : null;
    const leases = await Leases.forTenant(pool, broker.agency_id, lead.id);
    const asked = req.query.unit ? await Store.findByCode(pool, broker.agency_id, String(req.query.unit).slice(0, 20)) : null;
    const unit = asked && canView(broker, asked) ? asked : lead.follow_up_listing_id ? (await pool.query("SELECT * FROM listings WHERE " + Vis.units("listings") + " AND id = $1 AND agency_id = $2", [lead.follow_up_listing_id, broker.agency_id])).rows[0] : null;
    const rentOnly = requests.length > 0 && requests.every((r) => r.filters?.listing_type === "rent");
    const paymentOffers = await require("./payment").leadSection(pool, broker, lead, { canWork: canAct && !Stages.isClosed(lead.stage), lang, rentOnly, unit });
    // The viewing place starts from the unit's agency-only pin when this broker may see it.
    if (unit && (await UnitPrivacy.canSee(pool, broker, unit))) unit.mapsUrl = UnitPrivacy.mapsUrl(await UnitPrivacy.pinOf(pool, unit));
    const mergeOther = manager ? String(mergeWith || req.query.merge_other || "").trim() : "";
    const mergePreview = mergeOther ? await LeadMerge.preview(pool, broker, lead.id, mergeOther) : null;
    const path = V.leadPath(lead);
    // An open request for help stays on top; the form to ask for help waits with the other rows.
    const helpAsked = await Leads.openRequestsOn(pool, broker, lead.id);
    const helpBox = flagBox(lead, broker, helpAsked, lang, req.session.csrf, path, await Leads.teamLeadOf(pool, broker));
    const slots = await pickerData(pool, broker, lead, lang);
    const hidden = html`<input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="version" value="${lead.version}">`;
    return page(
      req,
      res,
      {
        title: `${Card.refLabel(lead.ref)} · ${Card.displayName(lead, lang)}`,
        nav: "leads",
        body: html`<div class="record-page">${notice ? Kit.notice({ tone: status >= 400 ? "bad" : noticeTone, text: notice, action: undoEvent
          ? html`<form method="post" action="${path}/undo" class="inline"><input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="event" value="${undoEvent}">${Kit.button({ label: L(lang, "تراجع", "Undo"), variant: "quiet", size: "sm", icon: "undo" })}</form>`
          : "" }) : ""}
${V.leadHeader(lead, lang)}
${canAct ? showingReasonCard(await ShowingReason.pending(pool, broker, lead), path, req.session.csrf, lang) : ""}
${canAct && req.query.suggest === "negotiation" ? Kit.notice({ tone: "info", data: { "suggest-stage": "negotiation" }, text: L(lang, "الليد عايز يقدّم عرض. انقل المرحلة لـ «تفاوض»؟", "The client wants to make an offer. Move the stage to Negotiation?"), action: Kit.button({ href: `${path}#stage`, label: L(lang, "المرحلة", "Stage"), size: "sm", variant: "quiet" }) }) : ""}
${!canAct ? "" : html`<details class="ui-card stage-line" id="stage"${liveDeal || req.query.suggest === "negotiation" ? html` open` : ""}><summary><span>${L(lang, "المرحلة", "Stage")}: <strong>${Stages.stageLabel(lead.stage, lang)}</strong></span></summary>
  <form method="post" action="${path}/stage" id="change-stage">${hidden}</form>
  <div class="stage-choices" role="group" aria-label="${L(lang, "المرحلة", "Stage")}">
    ${(() => {
      const stageChoices = Stages.visibleStages(broker.workspace, { currentStage: lead.stage });
      const showFutureHint = stageChoices.includes("future_opportunity");
      return stageChoices.map(s => s === "lost"
        ? html`<details class="stage-loss"${liveDeal ? html` open` : ""}><summary class="ui-chip stage-choice"${lead.stage === s ? html` aria-current="step"` : ""}>${Stages.stageLabel(s, lang)}</summary>
          <form method="post" action="${path}/stage">${hidden}<input type="hidden" name="stage" value="lost">
            <label>${L(lang, "ليه الليد ما تمّش؟", "Why lost")}<input name="lost_reason" list="lost-reason-presets" required pattern=".*\\S.*" maxlength="200" value="${(liveDeal && req.body.lost_reason) || lead.lost_reason || ""}"></label>
            ${liveDeal ? html`<label class="check"><input type="checkbox" name="confirm_live_deal" value="1" required> ${L(lang, "أيوه، سجّلها ما تمّتش والصفقة تفضل زي ما هي", "Yes, mark it lost and keep the deal")}</label>` : ""}
            <datalist id="lost-reason-presets">${Stages.LOST_REASONS.map(([, ar, en]) => html`<option value="${lang === "en" ? en : ar}"></option>`)}</datalist>
            ${showFutureHint ? html`<p class="ui-form-hint">${L(lang, "لو هيأجّل الشرا بس لسه مهتم، اختار «فرصة مستقبلية» بدل «ما تمّتش».", "If they're just postponing, use 'Future opportunity' instead of 'Lost'.")}</p>` : ""}
            ${Kit.button({ label: L(lang, "تأكيد إن الديل ما تمّش", "Confirm lost") })}
          </form></details>`
        : Kit.chip({ text: Stages.stageLabel(s, lang), type: "submit", name: "stage", value: s, pressed: s === lead.stage, disabled: s === lead.stage, cls: "stage-choice", attrs: { form: "change-stage" } }));
    })()}
  </div>
</details>`}
${canAct ? V.nextActionCard(require("../../domain/leadNextAction").forLead(lead, { viewing, showingAt, lang }), lead, lang) : ""}
${handoverEvent ? Kit.notice({ tone: "info", live: false, title: L(lang, "ملاحظة التسليم", "Handover note"), text: html`<span class="pre">${handoverEvent.data.handover_note}</span>`, data: { "handover-note": true } }) : ""}
${draft
  ? html`<section class="ui-card ui-notice ok" id="draft" data-follow-up-draft data-copy-scope>
  <h2>${draft.heading || html`${icon("edit", 16)} ${L(lang, "رسالة المتابعة (راجعها قبل ما تبعت)", "Follow-up message (check it before sending)")}`}</h2>
  <p class="pre" data-draft-text data-copy-src>${draft.text}</p>
  <p class="row">${draft.wa ? Kit.button({ href: draft.wa, label: L(lang, "ابعتها على واتساب", "Send on WhatsApp"), icon: "send", attrs: { target: "_blank", rel: "noopener noreferrer" }, data: { "draft-send": true } }) : html`<span class="muted">${L(lang, "الرقم ده أرضي؛ انسخ الرسالة وابعتها بنفسك.", "This number is a landline; copy the message and send it yourself.")}</span>`} ${Kit.button({ label: L(lang, "انسخ الرسالة", "Copy message"), type: "button", variant: "quiet", size: "sm", data: { copy: "self", "copy-fail": L(lang, "مقدرتش أنسخ. حدد الكلام وانسخه بإيدك.", "Couldn't copy. Select the text and copy it yourself.") } })}</p>
  <p class="muted">${L(lang, "اتكتبت من بيانات الليد بس. عشان تبقى بأسلوبك، حط مثال من رسايلك في الإعدادات.", "Written from this client's record only. To make it sound like you, add a sample of your messages in Settings.")}</p>
</section>`
  : ""}
${require("../../lib/authz").canClaimLead(broker, lead) ? html`<form method="post" action="${path}/claim">${hidden}${Kit.button({ label: L(lang, "استلم الليد", "Take lead") })}</form>` : ""}
${helpAsked.length ? helpBox : ""}
<div class="tabs ltabs">
  <input type="radio" name="lead_tab" id="lt-next" class="tab-radio" checked>
  <input type="radio" name="lead_tab" id="lt-req" class="tab-radio">
  <input type="radio" name="lead_tab" id="lt-hist" class="tab-radio">
  <div class="ui-tab-bar" role="tablist"><label for="lt-next" role="tab">${L(lang, "الملخص", "Summary")}</label><label for="lt-req" role="tab">${L(lang, "الطلبات", "Requests")}${requests.length ? ` (${requests.length})` : ""}</label><label for="lt-hist" role="tab">${L(lang, "السجل", "History")}</label></div>
  <div class="tab-panel" data-tab="lt-next">
${!canAct ? "" : html`<section class="ui-card" id="note"><h2>${icon("edit", 18)} ${L(lang, "تحديث لليد", "Add update")}</h2>
  <form method="post" action="${path}/note" class="stack">${hidden}<textarea name="text" rows="2" maxlength="1000" aria-label="${L(lang, "تحديث لليد", "Add update")}" required></textarea>${Kit.button({ label: L(lang, "سجّل التحديث", "Save update"), variant: "quiet" })}</form>
</section>
<div class="lead-actions">${mayNudge(broker) && lead.assigned_broker_id && lead.assigned_broker_id !== broker.id && !Stages.isClosed(lead.stage) ? html`<form method="post" action="${path}/nudge"><input type="hidden" name="back_to" value="${path}">${Kit.button({ label: L(lang, "اطلب تحديث من البروكر", "Ask the broker for an update"), variant: "quiet", icon: "bell", data: { "nudge-one": true } })}</form>` : ""}
  <form method="post" action="${path}/draft" class="ui-action-hint">${hidden}${Kit.button({ label: L(lang, "اكتبلي رسالة متابعة", "Draft a follow-up message"), variant: "quiet", icon: "chat", data: { ai: "follow_up" } })}${tip(templatesFor(clientLangOf(lead, lang)).draft, lang)}</form>
  ${Kit.button({ href: `/app/deals/new?lead=${Card.refLabel(lead.ref)}`, label: L(lang, "سجل صفقة", "Record deal"), icon: "deal", variant: "quiet" })}</div>`}
<div class="unit-sections">
${!canAct ? "" : openRow(html`<section class="ui-card" id="follow-up"><h2>${icon("calendar", 18)} ${L(lang, "المتابعة", "Follow-up")}</h2>
  ${Stages.isClosed(lead.stage)
    ? html`<p class="muted" data-closed-scheduling>${L(lang, "الليد ده مقفول — غيّر المرحلة فوق لو عايز تفتحه وتجدول متابعة.", "This lead is closed — change the stage above to reopen and schedule a follow-up.")}</p>`
    : html`<p class="ui-form-hint">${L(lang, "حدد تذكير للمتابعة من غير ما تبعت رسالة لليد.", "Set a reminder without messaging the client.")}</p>
  <form method="post" action="${path}/follow-up" class="stack ui-compact-form" id="follow-up-form">${hidden}
    ${dateTimeField({ label: L(lang, "التاريخ والوقت بتوقيت القاهرة", "Date and time (Cairo)"), value: lead.follow_up_status === "open" ? Stages.toCairoLocal(lead.next_follow_up_at) : Stages.nextHourLocal(), slots })}<input type="hidden" name="kind" value="call">
    <label>${L(lang, "ملاحظة", "Note")}<input name="note" maxlength="300" value="${lead.follow_up_status === "open" ? lead.follow_up_note || "" : ""}"></label>
  </form>
  <div class="ui-row fu-actions">${Kit.button({ label: L(lang, "حفظ المتابعة", "Save follow-up"), attrs: { form: "follow-up-form" } })}
  ${lead.follow_up_status === "open" ? html`<form method="post" action="${path}/follow-up/done">${hidden}${Kit.button({ label: L(lang, "المتابعة خلصت", "Follow-up done"), variant: "quiet", icon: "check" })}</form>
  <form method="post" action="${path}/follow-up/postpone">${hidden}${Kit.button({ label: L(lang, "أجّل يوم", "Postpone a day"), variant: "quiet", icon: "calendar" })}</form>
  ${(lead.follow_up_kind || "call") === "call" ? html`<form method="post" action="${path}/follow-up/cancel" data-confirm="${L(lang, "تلغي مكالمة المتابعة؟", "Cancel the follow-up call?")}">${hidden}${Kit.button({ label: L(lang, "الغي المكالمة", "Cancel call"), variant: "quiet", danger: true })}</form>` : ""}` : ""}</div>`}
</section>`)}
${!canAct ? "" : openRow(viewingSection({ askedCode: asked && unit === asked ? unit.code : "",  lead, viewing, unit, path, hidden, lang, slots, pickedAt: validPicked(req.query.at) }), Boolean(validPicked(req.query.at)))}
${openRow(offersSection({ offers, lead, unit, path, hidden, lang, canEdit: canEditLead(broker, lead) }))}
${openRow(paymentOffers)}
<div hx-get="${path}/sent-links" hx-trigger="load" hx-swap="outerHTML" data-no-lock>
  ${Kit.button({ href: `/app/links?leadRef=${Card.refLabel(lead.ref)}`, label: L(lang, "اللينكات المرسلة", "Sent links"), variant: "quiet", size: "sm" })}
</div>
${leases.length
  ? openRow(html`<section class="ui-card" id="leases"><h2>${icon("key", 18)} ${L(lang, "إيجار", "Lease")}</h2><ul>${leases.map(
      (z) => html`<li data-tenant-lease="${z.code}"><a href="/app/units/${encodeURIComponent(z.code)}#lease">${z.code}</a> · ${L(lang, `من ${Stages.cairoDay(new Date(z.start_date))} لحد ${Stages.cairoDay(z.end)}`, `${Stages.cairoDay(new Date(z.start_date))} to ${Stages.cairoDay(z.end)}`)}</li>`
    )}</ul></section>`)
  : ""}
${manager && (!broker.workspace || require("../../domain/segments").allows(broker.workspace, "assignLeads"))
  ? openRow(html`<section class="ui-card" id="assign"><h2>${icon("team", 18)} ${L(lang, "تسليم لبروكر تاني", "Reassign")}</h2>
  <form method="post" action="${path}/assign" class="row">${hidden}
    <select name="broker"><option value="">${L(lang, "مش متسلم لحد", "Unassigned")}</option>${brokers.map((b) => html`<option value="${b.id}"${b.id === lead.assigned_broker_id ? html` selected` : ""}>${V.brokerLabel(b, lang)}</option>`)}</select>
    <input name="note" maxlength="500" placeholder="${L(lang, "ملاحظة تسليم (اختياري)", "Handover note (optional)")}">
    ${Kit.button({ label: L(lang, "تسليم", "Assign") })}
  </form>
</section>`)
  : ""}
${manager
  ? html`${openRow(html`<section class="ui-card" id="merge"><h2>${icon("link", 18)} ${L(lang, "دمج ليد مكرر", "Merge a duplicate")}</h2>
  <p class="muted">${L(lang, "لو الليد ده متسجل مرتين برقمين مختلفين: اكتب رقم السجل التاني (L-…) مرتين، وكل حاجة فيه (أرقامه، تاريخه، طلباته، معايناته، صفقاته) هتتنقل هنا، والسجل التاني هيتمسح. مش هينفع تتراجع بعد كده.", "If this client is saved twice under two numbers: type the other record's reference (L-…) twice; everything on it (numbers, history, requests, showings, deals) moves here and the other record is deleted. This can't be undone.")}</p>
  <form method="get" action="${path}#merge" class="row">
    <label>${L(lang, "معاينة التعارضات", "Preview conflicts")}<input name="merge_other" dir="ltr" placeholder="L-0042" size="8" value="${mergeOther}"></label>
    ${Kit.button({ label: L(lang, "اعرض التعارضات", "Check conflicts"), variant: "quiet" })}
  </form>
  ${mergePreview?.ok ? Kit.notice({ tone: mergePreview.conflicts.length ? "warn" : "ok", data: { "merge-preview": true }, title: mergePreview.conflicts.length ? L(lang, "راجع التعارضات قبل الدمج:", "Review conflicts before merging:") : L(lang, "مفيش تعارضات — جاهز للدمج.", "No conflicts — ready to merge."), text: mergePreview.conflicts.map((c) => ({ stage: L(lang, `المرحلة: ${Stages.stageLabel(mergePreview.keep.stage, lang)} / ${Stages.stageLabel(mergePreview.drop.stage, lang)} → ${Stages.stageLabel(mergePreview.result.stage, lang)}`, `Stage: ${Stages.stageLabel(mergePreview.keep.stage, lang)} / ${Stages.stageLabel(mergePreview.drop.stage, lang)} → ${Stages.stageLabel(mergePreview.result.stage, lang)}`), assignee: L(lang, "الليد متسلم لبروكرين مختلفين", "Assigned to two different brokers"), follow_up: L(lang, "السجلين عندهم متابعة مفتوحة", "Both have open follow-ups"), phones_overflow: L(lang, "أكتر من 3 أرقام (الباقي هيتحفظ كملاحظة)", "More than 3 phone numbers (extras saved as a note)") })[c] || c).join(" · ") }) : mergePreview?.error ? html`<p class="bad-text">${L(lang, "مش لاقيين السجل التاني أو مش ينفع تدمجه.", "Other record not found or cannot be merged.")}</p>` : ""}
  <form method="post" action="${path}/merge" class="row">${hidden}
    ${mergePreview?.ok ? mergeChoices(mergePreview, lang) : ""}
    <label>${L(lang, "السجل التاني", "The other record")}<input name="other" required dir="ltr" placeholder="L-0042" size="8" value="${mergePreview?.ok ? mergePreview.drop.ref : ""}"></label>
    <label>${L(lang, "اكتبه تاني للتأكيد", "Type it again to confirm")}<input name="confirm" required dir="ltr" size="8"></label>
    ${Kit.button({ label: L(lang, "ادمج هنا", "Merge into this one"), danger: true })}
  </form>
</section>`, Boolean(mergeOther))}
${openRow(html`<section class="ui-card" id="privacy"><h2>${icon("lock", 18)} ${L(lang, "بيانات الليد (للمدير)", "Client data (managers)")}</h2>
  ${isAgencyOwner(broker) ? html`<p>${Kit.button({ href: `${path}/export`, label: L(lang, "تصدير بياناته (ملف مضغوط)", "Export their data (zip)"), variant: "quiet" })}</p>` : ""}
  <form method="post" action="${path}/erase" class="row">${hidden}
    <label>${L(lang, "للمسح النهائي اكتب آخر 4 أرقام من رقمه", "To erase for good, type the last 4 digits of their number")}<input name="confirm" inputmode="numeric" maxlength="4" pattern="[0-9٠-٩]{4}" required dir="ltr"></label>
    ${Kit.button({ label: L(lang, "امسح الليد", "Erase the client"), danger: true })}
  </form>
  <p class="muted">${L(lang, "المسح نهائي: الليد وتاريخه وطلباته بيتمسحوا، والصفقات بتفضل من غير اسمه ورقمه.", "Erasing is final: the client, their history and requests are deleted; deals stay without their name and number.")}</p>
</section>`)}`
  : ""}
<details class="acc lead-extra ui-options"><summary>${icon("settings", 16)} ${L(lang, "خيارات تانية", "More options")}</summary><div class="acc-body">
${!canAct ? "" : html`<form method="post" action="${path}/lang" class="row" data-lang-switch>${hidden}<span class="muted ui-small">${icon("globe", 14)} ${L(lang, "لغة الرسائل لليد", "Client message language")}</span>${["ar", "en"].map((code) => Kit.button({ label: code === "en" ? L(lang, "إنجليزي", "English") : L(lang, "عربي", "Arabic"), name: "lang", value: code, variant: lead.lang === code ? "main" : "quiet", size: "sm", attrs: { "aria-pressed": lead.lang === code ? "true" : "false" } }))}${lead.lang ? html`${Kit.button({ label: L(lang, "استخدم لغة البروكر", "Use the broker's language"), name: "lang", value: "", variant: "quiet", size: "sm" })}` : html`<span class="muted ui-small">${L(lang, "دلوقتي: لغة البروكر", "Now: the broker's language")}</span>`}</form>`}
${isAgencyOwner(broker) ? html`<form method="post" action="${path}/portfolio" class="row" data-portfolio><input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="value" value="${lead.is_private ? "0" : "1"}">${Kit.button({ label: lead.is_private ? L(lang, "شيل الـ VIP", "Remove VIP") : L(lang, "خليه VIP", "Make VIP"), variant: "quiet" })}${lead.is_private ? Kit.tag({ text: L(lang, "VIP", "VIP"), tone: "warn", icon: "star" }) : ""}</form>` : ""}
${manager ? html`<p class="muted" data-merge-hint>${icon("link", 14)} ${L(lang, "نفس الليد متسجل برقم تاني؟", "Same client saved under another number?")} <a href="#merge">${L(lang, "ادمج السجلين", "Merge the two records")}</a></p>` : ""}
</div></details>
${helpAsked.length ? "" : helpBox}
</div>
${await ownerLine(lead, broker, lang)}
  </div>
  <div class="tab-panel" data-tab="lt-req">
${Stages.WANTS_UNIT.includes(lead.kind) || requests.length
  ? html`<section class="ui-card" id="requests"><h2>${icon("search", 18)} ${L(lang, "طلبات الليد", "Requests")} (${requests.length}/${LeadRequests.MAX_REQUESTS})</h2>
  ${requests.length
    ? html`<ul>${requests.map(
        (r) => {
          const elig = LeadRequests.alertEligibility(r.filters);
          const alertLabel = r.alerts_enabled
            ? html` · ${Kit.tag({ text: L(lang, "التنبيهات شغالة", "Alerts on"), tone: "ok", icon: "bell" })}`
            : html` · <span class="ui-muted">${elig.ok ? L(lang, "التنبيهات متوقفة", "Alerts paused") : missingAlertMsg(elig.missing, lang)}</span>`;
          return html`<li data-request="${r.id}">${Card.requestSummary(r.filters, lang)} · <a href="/app/search?f=${SearchLink.encodeFilters(r.filters)}">${icon("units", 15)} ${r.matches.total} ${L(lang, "وحدة مناسبة", "fit now")}</a>${alertLabel}
  ${!canAct ? "" : r.alerts_enabled ? html`<form method="post" action="${path}/requests/alerts" class="inline">${hidden}<input type="hidden" name="request" value="${r.id}"><input type="hidden" name="enabled" value="0">${Kit.button({ label: L(lang, "وقّف التنبيهات", "Pause alerts"), variant: "quiet", size: "sm" })}</form>` : elig.ok ? html`<form method="post" action="${path}/requests/alerts" class="inline">${hidden}<input type="hidden" name="request" value="${r.id}"><input type="hidden" name="enabled" value="1">${Kit.button({ label: L(lang, "شغّل التنبيهات", "Resume alerts"), variant: "quiet", size: "sm" })}</form>` : ""}
  ${!canAct ? "" : html`<form method="post" action="${path}/requests/fulfil" class="inline">${hidden}<input type="hidden" name="request" value="${r.id}">${Kit.button({ label: L(lang, "اتنفذ", "Fulfilled"), variant: "quiet", size: "sm", icon: "check" })}</form>
  ${refineForm(r.filters, lang, { action: `${path}/requests/edit`, method: "post", hidden: html`${hidden}<input type="hidden" name="request" value="${r.id}">`, summary: L(lang, "عدّل الطلب", "Edit request"), submit: L(lang, "حفظ التعديل", "Save changes"), clear: null, places: false })}
  <form method="post" action="${path}/requests/delete" class="inline" data-confirm="${L(lang, `تمسح الطلب «${Card.requestSummary(r.filters, lang)}»؟ مش هينفع ترجع.`, `Remove the request “${Card.requestSummary(r.filters, lang)}”? This can't be undone.`)}">${hidden}<input type="hidden" name="request" value="${r.id}">${Kit.button({ label: L(lang, "امسح", "Remove"), variant: "quiet", danger: true, size: "sm", icon: "trash" })}</form>`}
  ${r.matches.rows.length
    ? html`<ul>${r.matches.rows.slice(0, 3).map(
        (u) => {
          const isPrimary = u.inventory_type === "developer_model" || Boolean(u.is_primary_developer);
          const upd = u.updated_at || u.confirmed_at || u.created_at;
          const days = !isPrimary && upd ? Math.max(0, Math.floor((Date.now() - new Date(upd).getTime()) / (24 * 3600 * 1000))) : null;
          const meta = [
            u.price_display || "",
            u.compound || u.district || "",
            isPrimary ? L(lang, "سعر مطور", "Developer catalogue") : (days !== null ? (days === 0 ? L(lang, "اتحدثت النهاردة", "Updated today") : L(lang, `آخر تحديث من ${days} يوم`, `Last updated ${days}d ago`)) : "")
          ].filter(Boolean).join(" · ");
          return html`<li data-match="${u.code}">${!canAct ? "" : Kit.checkbox({ name: "code", value: u.code, label: L(lang, "اختار", "Select"), attrs: { class: "pick", form: "shortlist", "aria-label": `${L(lang, "اختار", "Select")} ${u.code}` } })}<a href="/app/units/${encodeURIComponent(u.code)}">${u.code}</a>${meta ? html` <span class="ui-muted">· ${meta}</span>` : ""} ${reasonTags([...reasonsFor(r.filters, u, lang), ...refusalReasons(refused, u, lang)], lang)} ${!canAct ? "" : html`<form method="post" action="${path}/send" class="inline" target="_blank">${hidden}<input type="hidden" name="code" value="${u.code}">${Kit.button({ label: L(lang, "ابعت لليد", "Send to client"), variant: "quiet", size: "sm", icon: "chat" })}</form> <form method="post" action="${path}/send/confirm" class="inline">${hidden}<input type="hidden" name="code" value="${u.code}">${Kit.button({ label: L(lang, "اتأكدت إنها اتبعتت", "Confirm sent"), variant: "quiet", size: "sm", icon: "check" })}</form> ${tip(templatesFor(clientLangOf(lead, lang)).unit, lang)}`}</li>`;
        }
      )}</ul>`
    : ""}</li>`;
        }
      )}</ul>`
    : html`<p class="muted">${L(lang, "مفيش طلب لسه. ضيف طلب وهبلغك أول ما تنزل وحدة تناسبه.", "No request yet. Add one and you'll hear when a unit that fits comes in.")}</p>`}
  ${canAct && requests.some((r) => r.matches.rows.length) ? shortlistBar(lang, { lead: Card.refLabel(lead.ref) }) : ""}
  ${canAct && requests.length < LeadRequests.MAX_REQUESTS
    ? refineForm(null, lang, { action: `${path}/requests`, method: "post", hidden, summary: html`${icon("plus", 16)} ${L(lang, "طلب جديد", "Add a request")}`, submit: L(lang, "حفظ الطلب", "Save the request"), clear: null })
    : canAct && requests.length ? placeList() : ""}
</section>`
  : ""}
${Stages.WANTS_UNIT.includes(lead.kind) || requests.length ? "" : html`<p class="ui-card muted">${L(lang, "الليد ده مش بيدور على وحدة.", "This client isn't looking for a unit.")}</p>`}
  </div>
  <div class="tab-panel" data-tab="lt-hist">
${tl ? V.timelineList(tl.rows, lang, { more: tl.more, lead }) : ""}
  </div>
</div>
${V.bottomBar(lead, lang, broker.name, hidden, { log: canAct })}</div>`
      },
      status
    );
  }

  const loadOr404 = async (req, next) => {
    const lead = await Leads.getLead(pool, req.session.broker, req.params.ref);
    if (!lead) next();
    return lead;
  };

  web.get("/leads/:ref/sent-links", async (req, res, next) => {
    const { broker } = req.session;
    const lead = await loadOr404(req, next);
    if (!lead) return;
    const summary = await linkSummary(pool, broker, { leadRef: Card.refLabel(lead.ref) }, langOf(req), { leadId: lead.id });
    return res.type("html").send(String(summary));
  });

  // The agency owner moves a lead in or out of the private portfolio.
  web.post("/leads/:ref/portfolio", async (req, res, next) => {
    const lead = await loadOr404(req, next);
    if (!lead) return;
    if (!isAgencyOwner(req.session.broker)) return next();
    await Portfolio.setPrivate(pool, req.session.broker, "lead", lead.id, req.body.value === "1");
    return res.redirect(303, `/app/leads/${encodeURIComponent(req.params.ref)}`);
  });

  // The lead's history with filters: date (Cairo days, from and to inclusive) and the person who acted.
  web.get("/leads/:ref/history", async (req, res, next) => {
    const broker = req.session.broker;
    const lang = langOf(req);
    const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) && !Number.isNaN(Date.parse(v + "T00:00:00Z")) ? String(v) : null);
    const fromDay = day(req.query.from);
    const toDay = day(req.query.to);
    const from = fromDay ? LeadRules.cairoMidnight(fromDay) : null;
    const to = toDay ? new Date(LeadRules.cairoMidnight(toDay).getTime() + 24 * 3600 * 1000) : null;
    const person = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(req.query.person || "")) ? req.query.person : null;
    const beforeId = /^\d+$/.test(String(req.query.before || "")) ? req.query.before : null;
    const h = await Leads.historyFor(pool, broker, req.params.ref, { from, to, brokerId: person, beforeId });
    if (!h) return next();
    const people = await Leads.historyPeople(pool, broker);
    const base = `/app/leads/${Card.refLabel(h.lead.ref)}/history`;
    const keep = (extra = {}) => {
      const q = new URLSearchParams({ ...(fromDay ? { from: fromDay } : {}), ...(toDay ? { to: toDay } : {}), ...(person ? { person } : {}), ...extra });
      const str = q.toString();
      return str ? `${base}?${str}` : base;
    };
    const title = L(lang, `سجل ${Card.displayName(h.lead, lang)}`, `History of ${Card.displayName(h.lead, lang)}`);
    return page(req, res, {
      title,
      nav: "leads",
      body: html`${Kit.pageHeading({ title, glyph: "calendar", back: { href: `/app/leads/${Card.refLabel(h.lead.ref)}`, label: L(lang, "رجوع لليد", "Back to the lead") } })}
<form method="get" action="${base}" class="row" data-history-filter>
  <label>${L(lang, "من", "From")} <input type="date" name="from" value="${fromDay || ""}"></label>
  <label>${L(lang, "لغاية", "To")} <input type="date" name="to" value="${toDay || ""}"></label>
  <label>${L(lang, "مين عمل", "Who did it")}
    <select name="person"><option value="">${L(lang, "الكل", "Everyone")}</option>${people.map((p) => html`<option value="${p.id}"${p.id === person ? html` selected` : ""}>${p.name}</option>`)}</select></label>
  ${Kit.button({ label: L(lang, "فلتر", "Filter"), variant: "quiet" })}
</form>
<section class="ui-card"><ul class="timeline" data-history-list>${V.timelineEvents(h.rows, lang, h.lead)}</ul>
${h.more ? html`<a href="${keep({ before: h.rows[h.rows.length - 1].id })}">${L(lang, "الأقدم ←", "Older →")}</a>` : ""}
${h.rows.length ? "" : html`<p class="muted">${L(lang, "مفيش حاجة بالفلتر ده.", "Nothing matches this filter.")}</p>`}</section>`,
    });
  });

  web.get("/leads/:ref", async (req, res, next) => {
    // An old link to a merged record opens the one it was merged into (for whoever may see that one).
    if (!(await Leads.getLead(pool, req.session.broker, req.params.ref))) {
      const kept = await LeadMerge.keptFor(pool, req.session.broker, req.params.ref);
      if (kept) return res.redirect(303, V.leadPath(kept));
    }
    const lead = await loadOr404(req, next);
    if (!lead) return;
    const lang = langOf(req);
    const done = {
      saved: L(lang, "اتسجل.", "Saved."),
      known: L(lang, "الليد ده كان متسجل؛ اتضاف عليه.", "This client was already saved; added to that lead."),
      stage: L(lang, "المرحلة اتحفظت.", "Stage saved."),
      follow_up: L(lang, "المتابعة اتحفظت.", "Follow-up saved."),
      follow_up_done: L(lang, "المتابعة خلصت.", "Follow-up done."),
      follow_up_cancelled: L(lang, "مكالمة المتابعة اتلغت.", "Follow-up call cancelled."),
      showing_came: L(lang, "المعاينة اتقفلت. حدد متابعة.", "Showing closed. Set the follow-up."),
      showing_noshow: L(lang, "اتسجل إنه مجاش. حدد ميعاد جديد.", "Marked as no show. Set a new time."),
      note: L(lang, "التحديث اتسجّل.", "Update saved."),
      contacted: L(lang, "اتسجل إنك كلمته.", "Marked as contacted."),
      no_answer: L(lang, "اتسجل إنه ما ردش.", "Marked as no answer."),
      busy: L(lang, "اتسجل إن الخط مشغول — حدّد ميعاد متابعة.", "Marked as busy — schedule a callback."),
      call_later: L(lang, "اتسجل إنه طلب نكلمه بعدين — حدّد ميعاد.", "Marked as call later — pick a time."),
      interested: L(lang, "اتسجل إنه مهتم.", "Marked as interested."),
      not_interested: L(lang, "اتسجل إنه مش مهتم — اقفل الليد بسبب لو خلصت.", "Marked as not interested — mark lost with a reason if done."),
      wrong_number: L(lang, "اتسجل إنه رقم غلط — تقدر تحوله سبام.", "Marked as wrong number — you can mark it junk."),
      assigned: L(lang, "اتسلم.", "Assigned."),
      undone: L(lang, "اتلغى آخر تعديل.", "Last change undone."),
      undone_call: L(lang, "رجّعنا مكالمة المتابعة.", "Follow-up call restored."),
      merged: L(lang, "السجلين اتدمجوا في سجل واحد.", "The two records are now one."),
      request: L(lang, "الطلب اتحفظ؛ هتتبلغ بالوحدات الجديدة اللي تناسبه.", "Request saved; you'll hear about new units that fit."),
      request_off: L(lang, "الطلب اتحفظ. التنبيهات لسه مش شغالة؛ السبب جنب الطلب.", "Request saved. Alerts aren't on yet; see why next to the request."),
      alerts_off: L(lang, "التنبيهات اتوقفت.", "Alerts paused."),
      offer: L(lang, "العرض اتسجل.", "Offer saved."),
      request_removed: L(lang, "الطلب اتمسح.", "Request removed."),
      flag: L(lang, "المدير اتبلّغ.", "The manager has been told."),
      flag_team_lead: L(lang, "التيم ليدر اتبلّغ.", "Your team lead has been told."),
      flag_owner: L(lang, "المالك اتبلّغ.", "The owner has been told."),
      lang: L(lang, "لغة الرسائل لليد اتحفظت.", "Client message language saved."),
      flag_handled: L(lang, "اتقفل الطلب.", "Marked as handled."),
      viewing_cancelled: L(lang, "المعاينة اتلغت. ابعت لليد إنها اتلغت لو كان مستنيها.", "Showing cancelled. Tell the client if they were expecting it."),
      viewing: L(lang, "المعاينة اتحفظت. الرقم ده أرضي، ابعت اللينك بنفسك.", "Showing saved. This number is a landline; send the link yourself.")
    };
    const key = req.query.saved ? "saved" : req.query.known ? "known" : req.query.done;
    const closedKnown = req.query.known && req.query.closed
      ? L(lang, "الليد ده كان مقفول قبل كده واتضاف له الاستفسار الجديد. راجع المرحلة وحدّد متابعة جديدة لو هتكمل معاه.", "This returning client was closed before; the new inquiry was added. Review the stage and schedule a fresh follow-up.")
      : null;
    return leadPage(req, res, lead, { notice: req.query.requestWarning ? L(lang, "الليد اتحفظ، لكن الطلب متحفظش. راجع تبويب الطلبات.", "Lead saved, but the client request could not be saved. Check the Requests tab.") : closedKnown || done[key] || null, noticeTone: req.query.requestWarning ? "warn" : closedKnown || !done[key] ? "info" : "ok", undoEvent: /^\d+$/.test(String(req.query.undo || "")) ? req.query.undo : null });
  });

  /** One write: the service result → redirect with Undo, or the page again with a 409/422/403. */
  function write(path, run, doneKey) {
    web.post(`/leads/:ref/${path}`, async (req, res, next) => {
      if (!(await writeGate(req, res))) return;
      const lang = langOf(req);
      const lead = await loadOr404(req, next);
      if (!lead) return;
      const version = req.body.version === undefined || req.body.version === "" ? null : Number(req.body.version);
      const r = await run(req, lead, version);
      // The page again (200), not a redirect: the message holds client info and a one-time token, so it never goes in a URL.
      if (r.ok && r.draft) return leadPage(req, res, (await Leads.getLead(pool, req.session.broker, lead.id)) || r.lead || lead, { draft: r.draft, notice: L(lang, "المعاينة اتحفظت.", "Showing saved."), noticeTone: "ok" });
      if (r.ok && r.redirect) return res.redirect(303, r.redirect);
      // From the lead board: back to the board, on the column the lead moved to.
      if ((r.ok || r.unchanged) && req.body.back === "board") {
        const params = new URLSearchParams({ moved: Card.refLabel((r.lead || lead).ref) });
        if (r.eventId) params.set("undo", r.eventId);
        const scope = String(req.body.board_broker || "");
        const { broker } = req.session;
        if (isManager(broker) && (UUID.test(scope) || scope === "none" || (scope === "me" && isAgencyOwner(broker)))) params.set("broker", scope);
        return res.redirect(303, `/app/leads/board?${params}#col-${(r.lead || lead).stage}`);
      }
      // Home's live card posting in place (htmx): no page back, the sections refresh themselves and one line says what happened.
      if (req.body.home === "1" && req.get("HX-Request") === "true" && ["contacted", "assign", "claim", "follow-up/done", "undo"].includes(path)) {
        return homeChanged(res, homeResult(r, path, req.body.outcome, Card.refLabel((r.lead || lead).ref), lang));
      }
      // One-click buttons on a list row: back to that list with a one-line result.
      if ((r.ok || r.unchanged) && path === "contacted" && req.body.back_to) {
        return res.redirect(303, withParam(backTo(req.body.back_to), req.body.outcome === "no_answer" ? "noanswer" : "called", Card.refLabel((r.lead || lead).ref)));
      }
      if ((r.ok || r.unchanged) && (path === "assign" || path === "claim") && req.body.back_to) {
        return res.redirect(303, withParam(backTo(req.body.back_to), "assigned", Card.refLabel((r.lead || lead).ref)));
      }
      if (r.ok || r.unchanged) return res.redirect(303, `${V.leadPath(r.lead || lead)}?done=${typeof doneKey === "function" ? doneKey(req, r) : doneKey}${r.eventId ? `&undo=${r.eventId}` : ""}`);
      const fresh = (await Leads.getLead(pool, req.session.broker, lead.id)) || lead;
      if (r.conflict) {
        return leadPage(req, res, fresh, { status: 409, notice: L(lang, "الليد اتعدل من مكان تاني (واتساب أو صفحة تانية) بعد ما فتحت الصفحة. دي آخر نسخة؛ عيد التعديل.", "This lead was changed elsewhere (WhatsApp or another tab) after you opened the page. This is the latest version; make your change again.") });
      }
      if (r.warning) {
        const refs = (r.deals || []).map((d) => `D-${String(d.ref).padStart(4, "0")}`).join(", ");
        return leadPage(req, res, fresh, { status: 409, notice: `${ErrorText.ofOrGeneric(r.warning, lang)}${refs ? ` (${refs})` : ""}`, liveDeal: r.warning === "lead_has_live_deal" });
      }
      if (r.error === "forbidden") return res.status(403).send(L(lang, "مش مسموح.", "Not allowed."));
      const why = {
        lost_reason_required: L(lang, "اكتب ليه الليد ما تمّش.", "Type why it was lost."),
        follow_up_time: L(lang, "اختار تاريخ ووقت.", "Choose a date and time."),
        past: L(lang, "الميعاد ده عدّى؛ اختار ميعاد جاي.", "That time has passed; choose a future one."),
        follow_up_past: L(lang, "الميعاد ده عدّى؛ اختار ميعاد جاي.", "That time has passed; choose a future one."),
        time_missing: L(lang, "الساعة كام؟ ابعت الميعاد بالساعة.", "What time? Send the time."),
        unknown_stage: L(lang, "المرحلة مش مظبوطة.", "That stage is not valid."),
        note_too_long: L(lang, "الملاحظة طويلة قوي؛ اختصرها.", "The note is too long; shorten it."),
        unit_not_found: L(lang, "كود الوحدة مش موجود.", "Unit code not found."),
        note_empty: L(lang, "الملاحظة فاضية.", "The note is empty."),
        flag_empty: L(lang, "اكتب محتاج إيه من المدير.", "Write what you need from the manager."),
        already_flagged: L(lang, "الليد ده مبلّغ عنه فعلاً.", "This lead is already flagged."),
        not_open: L(lang, "المعاينة دي مش مفتوحة.", "This showing is no longer open."),
        no_open_follow_up: L(lang, "مفيش متابعة مفتوحة.", "No open follow-up."),
        assignee: L(lang, "البروكر مش موجود.", "Unknown broker."),
        assignee_away: L(lang, "البروكر ده في إجازة ومش بياخد ليدز جديدة.", "This broker is away and takes no new leads."),
        previous_broker_suspended: L(lang, "الوسيط السابق موقوف. الليد هيفضل مع الوسيط الحالي.", "The previous broker is suspended. The lead stays with its current broker."),
        undo_expired: L(lang, "التراجع متاح 10 دقايق بس.", "Undo is only available for 10 minutes."),
        undo_blocked: L(lang, "مش ممكن التراجع: الليد اتعدل بعدها.", "Can't undo: the lead changed since."),
        already_undone: L(lang, "اتلغى قبل كده.", "Already undone."),
        not_undoable: L(lang, "ده مينفعش يتلغي.", "This can't be undone."),
        not_found: L(lang, "مش موجود.", "Not found."),
        request_budget: L(lang, "الميزانية مش مبلغ صحيح.", "The budget is not a valid amount."),
        request_empty: L(lang, "اختار فلتر واحد على الأقل (النوع، المكان أو السعر).", "Choose at least one filter (type, place or price)."),
        too_many_requests: L(lang, `الحد الأقصى ${LeadRequests.MAX_REQUESTS} طلبات لليد؛ امسح واحد الأول.`, `At most ${LeadRequests.MAX_REQUESTS} requests per client; remove one first.`),
        too_many_requests_broker: L(lang, "وصلت للحد الأقصى: 30 طلب مفتوح. امسح طلب قديم الأول.", "You have 30 open requests, the maximum. Remove an old one first.")
      }[r.error] || ErrorText.ofOrGeneric(r.error, lang);
      return leadPage(req, res, fresh, { status: 422, notice: why });
    });
  }

  const actor = (req) => req.session.broker;
  const logFlag = (req, event, kind = null) => {
    const b = actor(req);
    if (!b || b.test_real || b.view_of) return;
    require("../../lib/usageLog").recordQuiet(pool, { agencyId: b.agency_id, brokerId: b.id, channel: "web", events: [{ event, ok: true, ms: null, meta: { role: b.role || "broker", ...(kind ? { kind } : {}) } }] });
  };
  write("flag", async (req, lead, version) => {
    const to = ["owner", "team_lead"].includes(req.body.to) ? req.body.to : "manager";
    const r = await Leads.flagForManager(pool, actor(req), lead.id, req.body.text, { to, version });
    if (r?.ok) logFlag(req, "lead_flag_sent", to);
    return r;
  }, (req) => (["owner", "team_lead"].includes(req.body.to) ? `flag_${req.body.to}` : "flag"));
  write("flag/handle", async (req, lead, version) => {
    const r = await Leads.handleFlag(pool, actor(req), lead.id, req.body.reply, { version });
    if (r?.ok && !r.unchanged) logFlag(req, "lead_flag_done");
    return r;
  }, "flag_handled");
  write(
    "stage",
    async (req, lead, version) => {
      return Leads.setStage(pool, actor(req), lead.id, { stage: req.body.stage, lostReason: req.body.lost_reason, version, confirmLiveDeal: req.body.confirm_live_deal === "1" });
    },
    "stage"
  );
  write(
    "follow-up",
    async (req, lead, version) => {
      let listingId = null;
      const code = String(req.body.unit || "").trim();
      if (code) {
        const unit = await Store.findByCode(pool, actor(req).agency_id, code);
        if (!unit) return { error: "unit_not_found" };
        listingId = unit.id;
      }
      const at = Stages.fromCairoLocal(req.body.at);
      return Leads.setFollowUp(pool, actor(req), lead.id, { at, kind: req.body.kind === "viewing" ? "viewing" : "call", listingId, note: req.body.note, version });
    },
    "follow_up"
  );
  write(
    "viewing",
    async (req, lead, version) => {
      const code = String(req.body.unit || "").trim();
      const listing = code ? await Store.findByCode(pool, actor(req).agency_id, code) : null;
      if (code && !listing) return { error: "unit_not_found" };
      const msgLang = req.body.msg_lang === "en" ? "en" : req.body.msg_lang === "ar" ? "ar" : langOf(req);
      const r = await Viewings.schedule(pool, actor(req), lead.id, { at: Stages.fromCairoLocal(req.body.at), listing, place: req.body.place, version, lang: msgLang });
      // Show the message with Copy and "Send on WhatsApp" (a replay has no message: back to the lead).
      if (!r.ok) return r;
      return r.message ? { ...r, draft: { text: r.message, wa: r.wa, heading: L(langOf(req),"رسالة المعاينة لليد (راجعها قبل ما تبعت)", "Showing message for the client (check it before sending)") } } : { ...r, redirect: `${V.leadPath(r.lead || lead)}?done=viewing#viewing` };
    },
    "viewing"
  );
  web.get("/leads/:ref/viewing.ics", async (req, res, next) => {
    const lead = await loadOr404(req, next);
    if (!lead) return;
    const v = await Viewings.latestFor(pool, req.session.broker.agency_id, lead.id);
    if (!v || !Viewings.OPEN.includes(v.status)) return next();
    const entry = Viewings.calendarEntry(v, { lang: langOf(req), forBroker: true, leadLabel: `${Card.refLabel(lead.ref)} · ${Card.displayName(lead, langOf(req))}` });
    res.type("text/calendar; charset=utf-8");
    res.set("Content-Disposition", 'attachment; filename="viewing.ics"');
    return res.send(Viewings.ics(v, entry));
  });
  // The time picker: the next week's days and hours (Cairo). A tap goes back to the lead's viewing form with that time.
  web.get("/leads/:ref/viewing/pick", async (req, res, next) => {
    const lead = await loadOr404(req, next);
    if (!lead) return;
    const lang = langOf(req);
    const path = V.leadPath(lead);
    const days = [];
    const start = Stages.fromCairoLocal(Stages.toCairoLocal(new Date()).slice(0, 10) + "T00:00");
    for (let d = 0; d < 7; d++) {
      const day = new Date(start.getTime() + d * 86400000 + 12 * 3600000);
      const key = Stages.toCairoLocal(day).slice(0, 10);
      days.push(html`<section class="ui-card" data-day="${key}"><h2>${new Date(day).toLocaleDateString(lang === "en" ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", weekday: "long", day: "numeric", month: "short" })}</h2><div class="row">${PICK_HOURS.map((h) => html`${Kit.button({ href: `${path}?at=${key}T${String(h).padStart(2, "0")}:00#viewing`, label: html`${String(h).padStart(2, "0")}:00`, variant: "quiet", size: "sm" })}`)}</div></section>`);
    }
    return page(req, res, {
      title: L(lang, "اختار ميعاد المعاينة", "Pick the showing time"),
      nav: "leads",
      body: html`${pageHeading({ title: L(lang, "اختار الميعاد", "Pick the time"), glyph: "calendar", back: { href: `${path}#viewing`, label: L(lang, "رجوع", "Back") } })}<p class="muted ui-small">${L(lang, "بتوقيت القاهرة. الضغطة بترجعك للمعاينة بالميعاد ده، وتقدر تعدّله.", "Cairo time. A tap takes you back to the showing with that time; you can still change it.")}</p>${days}`
    });
  });

  const expectedOf = (b) => (b?.expected_at || b?.expected_kind || b?.expected_event_id ? { at: b.expected_at || null, kind: b.expected_kind || null, eventId: b.expected_event_id || null } : null);
  write("viewing/cancel", async (req, lead, version) => {
    const v = await Viewings.latestFor(pool, req.session.broker.agency_id, lead.id);
    if (!v) return { error: "not_open" };
    return Viewings.cancel(pool, actor(req), v.id, { version });
  }, "viewing_cancelled");
  write("follow-up/cancel", (req, lead, version) => Leads.cancelFollowUp(pool, actor(req), lead.id, { version }), "follow_up_cancelled");
  write("follow-up/done", (req, lead, version) => Leads.completeFollowUp(pool, actor(req), lead.id, { version, expected: expectedOf(req.body) }), "follow_up_done");
  write("showing", async (req, lead, version) => {
    const came = req.body.came !== "0";
    const note = came ? L(langOf(req), "الليد حضر المعاينة", "The client came to the showing") : L(langOf(req), "الليد مجاش المعاينة", "The client did not come to the showing");
    const r = await Leads.completeFollowUp(pool, actor(req), lead.id, { version, showing: true, came, note });
    // Straight to the next step, as in the app: a follow-up after a visit, a new showing time after a no-show.
    return r.ok ? { ...r, redirect: `${V.leadPath(r.lead)}?done=${came ? "showing_came#follow-up" : "showing_noshow#viewing"}` } : r;
  });
  write("showing-reason", async (req, lead) => {
    const r = await ShowingReason.save(pool, actor(req), lead.id, req.body.event, req.body.reaction);
    return r.ok ? { ok: true, lead, redirect: `${V.leadPath(lead)}${r.suggestStage ? `?suggest=${r.suggestStage}` : ""}` } : r;
  });
  write("follow-up/postpone", async (req, lead, version) => {
    const r = await Leads.postponeFollowUp(pool, actor(req), lead.id, { days: 1, version, expected: expectedOf(req.body) });
    if (!r.ok || r.lead.follow_up_kind !== "viewing") return r;
    return { ...r, draft: { ...Viewings.movedNotice(r.lead, actor(req), langOf(req)), heading: L(langOf(req), "المعاينة اتأجلت. ابعت لليد الميعاد الجديد", "Showing moved. Send the client the new time") } };
  }, "follow_up");
  write("note", (req, lead, version) => Leads.addNote(pool, actor(req), lead.id, req.body.text, { version }), "note");
  // Same call as the app: POST contacted with an optional outcome ("answered" or "no_answer"; anything else is refused).
  write("contacted", (req, lead, version) => {
    const outcome = req.body.outcome || null;
    if (outcome && !Stages.CALL_OUTCOMES.includes(outcome)) return { error: "invalid_update" };
    return Leads.markContacted(pool, actor(req), lead.id, { outcome, version });
  }, (req) => (req.body.outcome && Stages.CALL_OUTCOMES.includes(req.body.outcome) && req.body.outcome !== "answered" ? req.body.outcome : "contacted"));
  write("assign", (req, lead, version) => Leads.assignLead(pool, actor(req), lead.id, req.body.broker || null, { version, note: req.body.note }), "assigned");
  write("claim", (req, lead, version) => Leads.claimLead(pool, actor(req), lead.id, { version }), "assigned");
  // PDPL (Q9): agency owners export a client's data (zip, 10 an hour); managers erase a client (the last 4 digits).
  web.get("/leads/:ref/export", async (req, res, next) => {
    const { broker } = req.session;
    if (!isAgencyOwner(broker)) return res.status(403).send(L(langOf(req), "لصاحب الشركة بس.", "Agency owner only."));
    const gate = await RateLimit.hit(pool, `lead_export:broker:${broker.id}`, RateLimit.LIMITS.leadExportBroker);
    if (!gate.allowed) return res.set("Retry-After", String(gate.retryAfterSec || 3600)).status(429).send(L(langOf(req), "طلبت تصدير كتير؛ جرب تاني بعد شوية.", "Too many exports; try again later."));
    const r = await Privacy.exportLead(pool, broker, req.params.ref);
    if (r.error === "not_found") return next();
    if (r.error) return res.status(403).send(L(langOf(req), "مش مسموح.", "Not allowed."));
    res.set("Cache-Control", "no-store").set("Content-Disposition", `attachment; filename="${r.filename}"`);
    return res.type("application/zip").send(r.zip);
  });

  web.post("/leads/:ref/erase", async (req, res, next) => {
    const lang = langOf(req);
    const { broker } = req.session;
    if (!isManager(broker)) return res.status(403).send(L(lang, "للمديرين بس.", "Managers only."));
    const r = await Privacy.eraseLead(pool, broker, req.params.ref, { confirm: req.body.confirm });
    if (r.error === "not_found") return next();
    if (r.error === "confirm") {
      const lead = await Leads.getLead(pool, broker, req.params.ref);
      return leadPage(req, res, lead, { status: 422, notice: L(lang, "الأرقام مش مطابقة لآخر 4 أرقام من رقم الليد. محدش اتمسح.", "Those aren't the last 4 digits of the client's number. Nothing was erased.") });
    }
    if (r.error) return res.status(403).send(L(lang, "مش مسموح.", "Not allowed."));
    return res.redirect(303, `/app/leads?erased=${Card.refLabel(r.ref)}`);
  });

  // "Send to client": a share link with the lead, then WhatsApp opens on the client's chat with the message ready.
  // N8: managers merge a duplicate record into this one (services/leadMerge.js).
  web.get("/leads/:ref/merge/preview", async (req, res, next) => {
    const lead = await loadOr404(req, next);
    if (!lead) return;
    const out = await LeadMerge.preview(pool, actor(req), lead.id, String(req.query.other || "").trim());
    if (out.error) return res.status(out.error === "forbidden" ? 403 : out.error === "not_found" ? 404 : 422).json({ error: out.error });
    return res.json(out);
  });
  web.post("/leads/:ref/merge", async (req, res, next) => {
    const lead = await loadOr404(req, next);
    if (!lead) return;
    const lang = langOf(req);
    const other = String(req.body.other || "").trim();
    // The page always sends the version it showed, so a real conflict is never decided without a choice.
    const out = await LeadMerge.merge(pool, actor(req), lead.id, other, {
      confirm: String(req.body.confirm || "").trim(), keepVersion: req.body.keepVersion ?? req.body.version, dropVersion: req.body.dropVersion,
      assigneeChoice: req.body.assigneeChoice, followUpChoice: req.body.followUpChoice
    });
    if (out.error === "forbidden") return res.status(403).send(L(lang, "للمديرين بس.", "Managers only."));
    if (out.error) {
      const why = { not_found: L(lang, "مش لاقيين السجل التاني.", "The other record wasn't found."), same: L(lang, "ده نفس السجل.", "That's this same record."), confirm: L(lang, "التأكيد مش مطابق لرقم السجل التاني.", "The confirmation doesn't match the other record's reference.") }[out.error] || ErrorText.ofOrGeneric(out.error, lang);
      // mergeWith shows the two records side by side again, with the choices.
      return leadPage(req, res, lead, { status: 422, notice: `${why}`, mergeWith: other });
    }
    return res.redirect(303, `${V.leadPath(out.lead)}?done=merged`);
  });

  // N2: the next message to the client, drafted from the lead's record (services/followUpDrafts.js).
  web.post("/leads/:ref/draft", async (req, res, next) => {
    const lead = await loadOr404(req, next);
    if (!lead) return;
    const lang = langOf(req);
    const out = await FollowUpDrafts.draft(pool, actor(req), lead.id, { lang: clientLangOf(lead, lang) });
    if (out.error) return leadPage(req, res, lead, { status: out.error === "ai" ? 503 : 429, notice: out.error === "ai" ? `${L(lang, "مقدرتش أكتب الرسالة دلوقتي، جرب كمان شوية.", "Couldn't draft the message right now; try again shortly.")}` : AiBlock.text(out.error, lang, { owner: isAgencyOwner(req.session.broker) }) });
    return leadPage(req, res, out.lead, { draft: out });
  });

  web.post("/leads/:ref/send", async (req, res, next) => {
    if (!(await writeGate(req, res))) return;
    const lead = await loadOr404(req, next);
    if (!lead) return;
    const unit = await Store.findByCode(pool, actor(req).agency_id, String(req.body.code || ""));
    const lang = langOf(req);
    if (unit && canView(actor(req), unit) && !ShareLinks.unshareable(unit) && canEditLead(actor(req), lead) && req.body.sendAgain !== unit.code) {
      const { rows } = await OpenedLinks.unified(pool, actor(req), { kind: "unit", unit: unit.code, leadId: lead.id, sort: "sent" });
      if (rows[0]) {
        const path = V.leadPath(lead);
        return page(req, res, {
          title: L(lang, "ابعت لليد", "Send to client"), nav: "leads",
          body: html`${Kit.pageHeading({ title: L(lang, "ابعت لليد", "Send to client"), back: { href: path, label: L(lang, "رجوع لليد", "Back to the lead") } })}
            ${previousShare(rows[0], lang)}
            <form method="post" action="${path}/send" class="row wrap">
              <input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="code" value="${unit.code}">
              ${Kit.button({ label: L(lang, "ابعت تاني", "Send again"), icon: "send", name: "sendAgain", value: unit.code })}
            </form>`
        });
      }
    }
    const r = await LeadRequests.sendToClient(pool, actor(req), lead.id, unit, { lang });
    if (r.ok) return res.redirect(303, r.url);
    if (r.error === "forbidden") return res.status(403).send(L(langOf(req), "مش مسموح.", "Not allowed."));
    return leadPage(req, res, lead, { status: 422, notice: `${L(langOf(req), "الوحدة دي مش متاحة.", "This unit isn't available.")}` });
  });
  write("lang", (req, lead, version) => Leads.setLang(pool, actor(req), lead.id, req.body.lang, { version }), "lang");
  const saveLeadRequest = (req, lead) => {
    const filters = SearchLink.filtersFromForm(req.body);
    const editing = String(req.body.request || "");
    // A typed budget that could not be read ("0", "-5", words) is refused, never dropped with "saved".
    const badBudget = ["price_min", "price_max"].some((k) => String(req.body[k] || "").trim() && !filters[k]);
    if (badBudget) return { error: "request_budget" };
    if (editing) return LeadRequests.editRequest(pool, actor(req), lead.id, editing, (old) => ({ filters: LeadRequests.editFromForm(old, req.body, langOf(req)) }));
    return LeadRequests.saveRequest(pool, actor(req), lead.id, filters);
  };
  // Only promise alerts when this request really has them on.
  const savedKey = (req, r) => (r.request?.alerts_enabled ? "request" : "request_off");
  write("requests", saveLeadRequest, savedKey);
  write("requests/edit", saveLeadRequest, savedKey);
  write("offers", (req, lead, version) => LeadOffers.add(pool, actor(req), lead.id, { amount: req.body.amount, by: req.body.by, unit: req.body.unit, validUntil: req.body.valid_until, deposit: req.body.deposit }, { version }), "offer");
  write("offers/answer", (req, lead) => LeadOffers.answer(pool, actor(req), lead.id, req.body.offer, req.body.status), "offer");
  write("requests/delete", (req, lead) => LeadRequests.removeRequest(pool, actor(req), lead.id, req.body.request), "request_removed");
  write("requests/alerts", (req, lead) => LeadRequests.setAlertsEnabled(pool, actor(req), lead.id, req.body.request, req.body.enabled === "1" || req.body.enabled === "true"), (req, r) => (r.alertsEnabled ? "request" : "alerts_off"));
  write("requests/fulfil", (req, lead) => LeadRequests.fulfilRequest(pool, actor(req), lead.id, req.body.request), "request_removed");
  web.post("/leads/:ref/send/confirm", async (req, res, next) => {
    if (!(await writeGate(req, res))) return;
    const lead = await loadOr404(req, next);
    if (!lead) return;
    const unit = await Store.findByCode(pool, actor(req).agency_id, String(req.body.code || ""));
    const r = await LeadRequests.confirmShared(pool, actor(req), lead.id, unit);
    if (r.error === "forbidden") return res.status(403).send(L(langOf(req), "مش مسموح.", "Not allowed."));
    return res.redirect(303, `${V.leadPath(lead)}?saved=1#requests`);
  });
  web.post("/leads/:ref/matches/status", async (req, res, next) => {
    if (!(await writeGate(req, res))) return;
    const lead = await loadOr404(req, next);
    if (!lead) return;
    const unit = await Store.findByCode(pool, actor(req).agency_id, String(req.body.code || ""));
    if (unit) await LeadRequests.setMatchStatus(pool, actor(req), lead.id, unit.id, { status: req.body.status, dismissReason: req.body.reason });
    return res.redirect(303, `${V.leadPath(lead)}#requests`);
  });
  write(
    "undo",
    async (req) => {
      const r = await Leads.undo(pool, actor(req), req.body.event);
      return r.ok ? { ok: true, lead: r.lead, undoneKind: r.undoneKind } : r.conflict ? { error: "undo_blocked" } : r;
    },
    (req, r) => (r.undoneKind === "follow_up_cancelled" ? "undone_call" : "undone")
  );
}

module.exports = { register, inputOf };
