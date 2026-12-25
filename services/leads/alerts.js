// services/leads/alerts.js — part of services/leads.js (moved unchanged; use services/leads.js from outside).
"use strict";

const Card = require("../../domain/leadCard");
const Authz = require("../../lib/authz");
const Notifications = require("../../lib/notifications");
const { brokerById } = require("./base");
const { L, en, leadUrl } = require("./shared");

/* ---------------------------------------------------------------------- */
/* Notifications (Q2)                                                      */
/* ---------------------------------------------------------------------- */

/** Every active manager except the one who acted (they know already). */
async function alertManagers(pool, actor, { dedupeKey, title, body, url, leadId, now }) {
  const out = [];
  for (const m of await Notifications.managersOf(pool, actor.agency_id)) {
    if (m.id === actor.id) continue;
    await Notifications.notifyBroker(pool, m, { kind: "manager_alert", dedupeKey, title: title(m), body: body(m), url, leadId, now });
    out.push({ broker_id: m.id, kind: "manager_alert" });
  }
  return out;
}

/** The assignee gets the lead card (that's the point of assigning); nobody else hears about it. */
async function sendCard(pool, actor, lead, assigneeId, now) {
  if (!assigneeId || assigneeId === actor.id) return [];
  const b = await brokerById(pool, lead.agency_id, assigneeId);
  if (!b) return [];
  await Notifications.notifyBroker(pool, b, {
    kind: "assignment",
    dedupeKey: `lead_assigned:${lead.id}:${b.id}:${lead.version}`,
    title: L(b, `🧑‍💼 ليد جديد ليك: ${Card.displayName(lead, "ar")} · ${Card.refLabel(lead.ref)}`, `🧑‍💼 New lead for you: ${Card.displayName(lead, "en")} · ${Card.refLabel(lead.ref)}`),
    body: Card.card(lead, { lang: en(b) ? "en" : "ar" }),
    url: leadUrl(lead),
    leadId: lead.id,
    push: { buttons: Notifications.leadButtons(b, lead) },
    now
  });
  return [{ broker_id: b.id, kind: "assignment" }];
}

/** A team lead (or broker) sent a lead back to the pool: every manager (owner included) hears it, the actor does not. */
async function alertManagersReturned(pool, actor, lead, now) {
  const out = [];
  const ref = Card.refLabel(lead.ref);
  for (const m of await Notifications.managersOf(pool, actor.agency_id)) {
    await Notifications.notifyBroker(pool, m, {
      kind: "assignment",
      dedupeKey: `lead_returned:${lead.id}:${m.id}:${lead.version}`,
      title: L(m, `↩️ ليد رجع من ${actor.name}: ${Card.displayName(lead, "ar")} · ${ref}`, `↩️ Lead sent back by ${actor.name}: ${Card.displayName(lead, "en")} · ${ref}`),
      body: Card.card(lead, { lang: en(m) ? "en" : "ar" }),
      url: leadUrl(lead),
      leadId: lead.id,
      now
    });
    out.push({ broker_id: m.id, kind: "assignment" });
  }
  return out;
}

/* ---------------------------------------------------------------------- */
/* Changes (version-checked, logged, undoable)                             */
/* ---------------------------------------------------------------------- */

/**
 * Loads and locks the lead, checks rights and version, applies the fields and logs one event.
 * @param {Function} change - lead → { fields, data } | { error } | { unchanged: true }
 * @returns {Promise<{ ok, lead, eventId } | { error } | { conflict, lead } | { unchanged, lead }>}
 */
// Changes a team lead hears about (on the lead's assignee's team).

/** Tells the team lead of the lead's assignee about an update or a status change (not to the one who made it). */
async function tellTeamLead(pool, actor, lead, kind, eventId, now) {
  if (!lead.assigned_broker_id || Authz.isManager(actor)) return; // a manager's action is not sent to the team lead
  const { rows } = await pool.query(
    "SELECT t.id, t.agency_id, t.name, t.role, t.is_active, t.preferred_lang, t.notify_prefs FROM brokers b JOIN brokers t ON t.id = b.team_lead_id WHERE b.id = $1 AND t.is_active",
    [lead.assigned_broker_id]
  );
  const tl = rows[0];
  if (!tl || tl.id === actor.id) return;
  const what = { note: L(tl, "تحديث", "update"), stage: L(tl, "تغيير مرحلة", "stage change"), contacted: L(tl, "اتكلّم", "contacted"), follow_up_set: L(tl, "متابعة", "follow-up"), follow_up_done: L(tl, "متابعة خلصت", "follow-up done"), follow_up_cancelled: L(tl, "متابعة اتلغت", "follow-up cancelled"), offer: L(tl, "عرض سعر", "offer"), flag: L(tl, "طلب مساعدة", "request"), flag_handled: L(tl, "طلب اتعالج", "request done") }[kind] || kind;
  await Notifications.notifyBroker(pool, tl, {
    kind: "team_activity",
    dedupeKey: `team:${eventId}:${tl.id}`,
    title: L(tl, `🧑‍💼 ${actor.name}: ${what} · ${Card.displayName(lead, tl.preferred_lang)}`, `🧑‍💼 ${actor.name}: ${what} · ${Card.displayName(lead, tl.preferred_lang)}`),
    body: Card.refLabel(lead.ref),
    url: leadUrl(lead),
    leadId: lead.id,
    now
  });
}

module.exports = { alertManagers, sendCard, alertManagersReturned, tellTeamLead };
