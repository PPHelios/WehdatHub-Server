// services/assistantQuery/attention.js — part of services/assistantQuery.js (moved unchanged; use services/assistantQuery.js from outside).
"use strict";

const HelperAnswers = require("../helperAnswers");
const Authz = require("../../lib/authz");
const Dash = require("../dashboards");
const Leads = require("../leads");
const LeadRules = require("../leadRules");
const { isManagerOrOwner, isTeamLead, dates } = require("./shared");
const { allowsFeature, hasMultiBrokerScope, resolveRange } = require("./common");
const { recommendedForAgency, lastAutoReminderAt } = require("./leadsList");

/**
 * Executes a single assistant query across Resale units, Primary projects, or CRM/Executive reports.
 */
async function runOpenedNoFollowup(pool, actor, en) {
  if (Authz.isDataEntry(actor)) {
    return { intent: "clarify", headline: en ? "Try unit filters instead." : "جرّب فلاتر الوحدات.", cards: [], actions: [], links: [], aiUsed: false };
  }
  // The same list the app opens on tap: GET /leads?queue=opened-no-followup (services/leads.js).
  const { rows, total } = await Leads.listLeads(pool, actor, { queue: "opened-no-followup", limit: 10, offset: 0 });
  const opened = new Map();
  if (rows.length) {
    (await pool.query(
      "SELECT lead_id, MAX(last_opened_at) AS at FROM share_links WHERE agency_id = $1 AND lead_id = ANY($2::uuid[]) AND revoked_at IS NULL GROUP BY lead_id",
      [actor.agency_id, rows.map((r) => r.id)]
    )).rows.forEach((r) => opened.set(r.lead_id, r.at));
  }
  const canAssign = (isManagerOrOwner(actor) || isTeamLead(actor)) && allowsFeature(actor, "assignLeads");
  const canNudge = (isManagerOrOwner(actor) || isTeamLead(actor)) && hasMultiBrokerScope(actor);
  const recommendedBrokers = canAssign ? await recommendedForAgency(pool, actor, new Set()) : [];
  return {
    intent: "crm_opened_no_followup",
    headline: en ? `Offer link opened · ${total} without follow-up` : `فتحوا العرض ومحدش تابع · ${total}`,
    windowLabel: en ? "Offer link opened (grouped by client)" : "فتح رابط العرض (مجمّع حسب الليد)",
    cards: [
      ...(canNudge ? await HelperAnswers.byBroker(pool, actor, { queue: "opened-no-followup" }, { title: en ? "Opened, no follow-up" : "فتح العرض من غير متابعة", en, now: new Date() }) : []),
      {
        kind: "stuck_leads",
        queue: "opened-no-followup",
        total,
        recommendedBrokers,
        canAssign,
        canNudge,
        items: rows.map((l) => ({
          ref: `L-${String(l.ref).padStart(4, "0")}`,
          name: l.name || null,
          stage: l.stage,
          version: Number(l.version || 1),
          assignee: l.assignee_name || null,
          assigneeId: l.assigned_broker_id || null,
          ...(opened.get(l.id) ? { note: `${en ? "Opened" : "فتح العرض"} ${new Date(opened.get(l.id)).toLocaleString(en ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` } : {}),
          createdAt: opened.get(l.id) ? new Date(opened.get(l.id)).toISOString() : null,
          lastAutoReminderAt: lastAutoReminderAt(l)
        }))
      }
    ],
    actions: [],
    links: [{ label: en ? "Sent offers" : "الروابط المرسلة", screen: "Links", params: { opened: true } }],
    aiUsed: false
  };
}

async function runApproachingSla(pool, actor, now, en) {
  const rules = await LeadRules.getRules(pool, actor.agency_id);
  // The same list the app opens on tap: GET /leads?queue=approaching-sla (services/leads.js).
  const { rows, total } = await Leads.listLeads(pool, actor, { queue: "approaching-sla", limit: 10, offset: 0 }, { now });
  const canAssign = (isManagerOrOwner(actor) || isTeamLead(actor)) && allowsFeature(actor, "assignLeads");
  const canNudge = (isManagerOrOwner(actor) || isTeamLead(actor)) && hasMultiBrokerScope(actor);
  const recommendedBrokers = canAssign ? await recommendedForAgency(pool, actor, new Set()) : [];
  return {
    intent: "crm_approaching_sla",
    headline: !total
      ? (en ? "No lead is close to the reply limit" : "مفيش ليدز قربت على وقت الرد")
      : rules.enabled
      ? (en ? `${total} lead(s) close to the reply limit` : `${total} ليد قربوا على وقت الرد`)
      : (en ? `${total} lead(s) waiting 40–59 min` : `${total} ليد مستنيين من 40 لـ 59 دقيقة`),
    windowLabel: rules.enabled ? (en ? "Agency SLA deadline" : "حسب قاعدة SLA") : (en ? "Waiting 40–59 min" : "انتظار 40–59 دقيقة"),
    cards: !total ? [] : [
      ...(canNudge ? await HelperAnswers.byBroker(pool, actor, { queue: "approaching-sla" }, { title: en ? "Near the deadline" : "قربوا على الميعاد", en, now: now }) : []),
      {
        kind: "stuck_leads",
        queue: "approaching-sla",
        total,
        recommendedBrokers,
        canAssign,
        canNudge,
        items: rows.map((l) => {
          const ts = rules.enabled ? l.response_due_at : l.created_at;
          return {
            ref: `L-${String(l.ref).padStart(4, "0")}`,
            name: l.name || null,
            stage: l.stage,
            version: Number(l.version || 1),
            assignee: l.assignee_name || null,
            assigneeId: l.assigned_broker_id || null,
            createdAt: ts ? new Date(ts).toISOString() : null,
            lastAutoReminderAt: lastAutoReminderAt(l)
          };
        })
      }
    ],
    actions: [],
    links: !total ? [] : [{ label: en ? "More details" : "تفاصيل أكتر", screen: "LeadsList", params: { queue: "approaching-sla" } }],
    aiUsed: false
  };
}

async function runStuckBrokers(pool, actor, routeInfo, now, en) {
  if (!isManagerOrOwner(actor) && !isTeamLead(actor)) {
    return {
      intent: "clarify",
      notForRole: true,
      headline: en ? "Team next-step rankings are limited to managers and team leads." : "ترتيب البروكرز متاح للمديرين وقادة الفرق بس.",
      windowLabel: en ? "Access scope" : "الصلاحيات",
      cards: [],
      actions: [],
      links: [{ label: en ? "My leads" : "الليدز بتوعي", screen: "LeadsList", params: {} }],
      aiUsed: false
    };
  }
  if (!hasMultiBrokerScope(actor)) {
    return {
      intent: "clarify",
      headline: en ? "Team next-step rankings require adding teammates to your workspace." : "ترتيب البروكرز متاح لما تضيف أعضاء للفريق.",
      windowLabel: en ? "Personal workspace" : "مساحة عمل فردية",
      cards: [],
      actions: [],
      links: [
        { label: en ? "My Stats" : "إحصائياتي", screen: "Dashboard", params: {} },
        { label: en ? "Plan" : "الباقة", screen: "Plan", params: {} }
      ],
      aiUsed: false
    };
  }
  const range = resolveRange(routeInfo.windowInfo, now, 30);
  const allRows = await Dash.brokerActivity(pool, actor.agency_id, { since: range.since, until: range.until });
  let scopedIds = null;
  if (isTeamLead(actor) && !isManagerOrOwner(actor)) {
    const { rows: mem } = await pool.query("SELECT id FROM brokers WHERE agency_id = $1 AND (id = $2 OR team_lead_id = $2)", [actor.agency_id, actor.id]);
    scopedIds = new Set(mem.map((r) => r.id));
  }
  const active = allRows
    .filter((b) => b.active !== false && (!scopedIds || scopedIds.has(b.id)))
    .sort((a, b) => Number(b.noNextStep || 0) - Number(a.noNextStep || 0) || Number(b.open || 0) - Number(a.open || 0) || a.name.localeCompare(b.name));
  const total = active.reduce((n, b) => n + Number(b.noNextStep || 0), 0);
  const stuck = active.filter((b) => Number(b.noNextStep) > 0).slice(0, 8);
  return {
    intent: "crm_stuck_brokers",
    headline: en ? `${total} open lead(s) without next step` : `${total} ليد مفتوح بدون خطوة جاية`,
    windowLabel: en ? "Open leads now" : "الليدز المفتوحة دلوقتي",
    cards: stuck.length ? [{
      kind: "bar_breakdown",
      title: en ? "Without a next step, by broker" : "من غير خطوة جاية لكل بروكر",
      rows: stuck.map((b) => ({ key: String(b.id), label: b.name, count: Number(b.noNextStep), link: { screen: "LeadsList", params: { broker: b.id } } }))
    }] : [],
    actions: [],
    links: isManagerOrOwner(actor) ? [{ label: en ? "Open Dashboard" : "لوحة الأداء", screen: "Dashboard", params: dates(range) }] : [],
    aiUsed: false
  };
}

module.exports = { runOpenedNoFollowup, runApproachingSla, runStuckBrokers };
