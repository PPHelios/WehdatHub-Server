// services/assistantQuery/leadsList.js — part of services/assistantQuery.js (moved unchanged; use services/assistantQuery.js from outside).
"use strict";

const Leads = require("../leads");
const LeadRules = require("../leadRules");
const { isTeamLead, isManagerOrOwner } = require("./shared");
const { allowsFeature, hasMultiBrokerScope } = require("./common");

async function recommendedForAgency(pool, actor, excludeIds = new Set()) {
  const { brokers } = await LeadRules.routingList(pool, actor.agency_id);
  const nowMs = Date.now();
  const teamScoped = isTeamLead(actor) && !isManagerOrOwner(actor)
    ? brokers.filter((b) => b.id === actor.id || b.team_lead_id === actor.id)
    : brokers;
  const available = teamScoped.filter((b) => !b.away_until || new Date(b.away_until).getTime() <= nowMs);
  const fresh = excludeIds.size ? available.filter((b) => !excludeIds.has(b.id)) : available;
  return (fresh.length ? fresh : available)
    .sort((a, b) => Number(a.open_leads || 0) - Number(b.open_leads || 0) || a.name.localeCompare(b.name))
    .slice(0, 5)
    .map((b) => ({ id: b.id, name: b.name, open: Number(b.open_leads || 0) }));
}

/** Last automatic Telegram reminder/nudge sent to the broker about this lead: the newest of the stamps the reminder jobs leave on the lead. */
function lastAutoReminderAt(r) {
  const t = [r.follow_up_reminded_at, r.nudged_at, r.interest_nudged_at, r.post_viewing_nudged_at, r.link_silence_nudged_at, r.sla_warning_sent_at]
    .filter(Boolean)
    .map((d) => new Date(d).getTime());
  return t.length ? new Date(Math.max(...t)).toISOString() : null;
}

/** Discipline rows with the id and whether this viewer may nudge that broker (POST /brokers/:id/nudge: managers any, a team lead their team). */
async function withNudgeFlags(pool, actor, rows) {
  const mgr = isManagerOrOwner(actor);
  const lead = !mgr && isTeamLead(actor);
  const mine = lead
    ? new Set((await pool.query("SELECT id FROM brokers WHERE agency_id = $1 AND team_lead_id = $2", [actor.agency_id, actor.id])).rows.map((r) => r.id))
    : new Set();
  return rows.map((b) => ({ ...b, brokerId: b.id, canNudgeBroker: b.id !== actor.id && (mgr || mine.has(b.id)) }));
}

async function runCrmLeads(pool, actor, queueHint, en, urgencyNow = null, ownOnly = false) {
  const queue = queueHint || "waiting-over-1h";
  const { rows, total } = await Leads.listLeads(pool, actor, { queue, ...(ownOnly ? { brokerId: actor.id } : {}), limit: 5, oldestFirst: Boolean(urgencyNow) }, urgencyNow ? { now: urgencyNow } : undefined);
  const canAssign = !ownOnly && (isManagerOrOwner(actor) || isTeamLead(actor)) && allowsFeature(actor, "assignLeads");
  const canNudge = !ownOnly && (isManagerOrOwner(actor) || isTeamLead(actor)) && hasMultiBrokerScope(actor);
  const stuckHolders = new Set(rows.map((r) => r.assigned_broker_id).filter(Boolean));
  // Who holds the queue: a bar per broker when a manager or team lead sees more than one.
  const split = canNudge && queue !== "unassigned" ? await Leads.queueByBroker(pool, actor, { queue }, urgencyNow ? { now: urgencyNow } : undefined) : null;
  // Reassign chips only fit leads nobody owns; assigned queues get "ask for update" / "open lead".
  const recommendedBrokers = canAssign && queue === "unassigned" ? await recommendedForAgency(pool, actor, stuckHolders) : [];
  const labelMap = {
    "waiting-over-1h": en ? "Leads waiting > 1h" : "ليدز مستنيين أكتر من ساعة",
    unassigned: en ? "Unassigned leads" : "ليدز من غير بروكر",
    overdue: en ? "Overdue follow-ups" : "متابعات متأخرة",
    "delayed-first-contact": en ? "Waiting over 24h for first contact" : "مفيش تواصل من أكتر من ٢٤ ساعة",
    uncontacted: en ? "Uncontacted leads" : "ليدز من غير تواصل"
  };
  return {
    intent: "crm_leads",
    headline: `${labelMap[queue] || labelMap["waiting-over-1h"]} · ${total}`,
    windowLabel: en ? "Live queue" : "القائمة الحالية",
    cards: [
      {
        kind: "stuck_leads",
        ...(urgencyNow ? { title: labelMap[queue] } : {}),
        queue,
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
          createdAt: l.created_at ? new Date(l.created_at).toISOString() : null,
          // How long they have waited, shown on the row.
          attentionSince: queue === "overdue" ? l.next_follow_up_at : l.created_at,
          lastAutoReminderAt: lastAutoReminderAt(l)
        }))
      },
      ...(split && split.byBroker.length > 1
        ? [{ kind: "bar_breakdown", title: en ? "By broker" : "حسب البروكر", rows: split.byBroker.slice(0, 8).map((b) => ({ key: String(b.id), label: b.name, count: b.count, link: { screen: "LeadsList", params: { queue, broker: String(b.id), label: `${labelMap[queue] || queue} · ${b.name}` } } })) }]
        : [])
    ],
    actions: [],
    links: total > 0 ? [{ label: en ? "View all leads" : "عرض كل الليدز", screen: "LeadsList", params: { queue, ...(ownOnly ? { broker: actor.id } : {}), label: labelMap[queue] || queue } }] : [],
    aiUsed: false
  };
}

module.exports = { recommendedForAgency, lastAutoReminderAt, withNudgeFlags, runCrmLeads };
