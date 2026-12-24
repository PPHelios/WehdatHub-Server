// services/assistantQuery/entry.js — part of services/assistantQuery.js (moved unchanged; use services/assistantQuery.js from outside).
"use strict";

const Router = require("../../domain/assistantRouter");
const Authz = require("../../lib/authz");
const Suggest = require("../../domain/assistantSuggestions");
const { hidesAvatar } = require("../../domain/avatars");
const { queryInner } = require("./router");
const { isManagerOrOwner, isTeamLead, langOf } = require("./shared");
const { hasMultiBrokerScope } = require("./common");

// A number after a Latin name reads backwards in Arabic ("Referral · 1" shows as "1 · Referral"); the mark keeps the order.
const rtlSafe = (text) => String(text).replace(/([A-Za-z][A-Za-z .'-]*)(?= · \d)/g, "$1\u200F");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Adds `avatarUrl` (null when unset) to every broker named in the answer's cards; only this agency's brokers are looked up. */
async function withAvatars(pool, actor, answer) {
  const refs = [];
  for (const c of answer?.cards || []) {
    for (const i of c.items || []) if (i.assigneeId || i.brokerId) refs.push([i, i.assigneeId || i.brokerId]);
    for (const r of c.recommendedBrokers || []) refs.push([r, r.id]);
    for (const r of c.rows || []) if (UUID.test(r.key || "")) refs.push([r, r.key]);
    if (c.kind === "broker_scorecard" && c.broker?.id) refs.push([c.broker, c.broker.id]);
  }
  if (!refs.length || !actor?.agency_id) return answer;
  const { rows } = await pool.query("SELECT id, role, avatar_path FROM brokers WHERE agency_id = $1 AND id = ANY($2::uuid[])", [actor.agency_id, [...new Set(refs.map(([, id]) => id))]]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const [o, id] of refs) {
    const b = byId.get(id);
    o.avatarHidden = hidesAvatar(b?.role);
    o.avatarUrl = o.avatarHidden ? null : require("../../lib/supabase").photoUrl(b?.avatar_path);
  }
  // Your own lead keeps your name but carries no holder id, so no app build offers "ask for update" from yourself.
  for (const c of answer.cards) if (c.kind === "stuck_leads") for (const i of c.items || []) if (i.assigneeId === actor.id) i.assigneeId = null;
  return answer;
}

/** Every answer carries follow-up chips (domain/assistantSuggestions), so no reply is a dead end. */
async function query(pool, params) {
  // The request language wins over the profile language for the answer text.
  if (params.lang === "en" || params.lang === "ar") params = { ...params, actor: { ...params.actor, preferred_lang: params.lang } };
  const r = await withAvatars(pool, params.actor, await queryInner(pool, params));
  if (r?.nextContext) r.nextContext.mode = Router.MODES.includes(params.mode) ? params.mode : "auto";
  const actor = params.actor;
  if (!r || r.error || r.intent === "lead_command" || r.awaitingSelection) return r;
  const role = Authz.isDataEntry(actor) ? "data_entry" : isManagerOrOwner(actor) ? "manager" : isTeamLead(actor) ? "team_lead" : "broker";
  const suggestions = Suggest.suggestionsFor({
    intent: r.notForRole ? "not_for_role" : r.intent,
    kind: r.intent === "unit_search" && r.units?.status === "none" ? "none" : undefined,
    role,
    lang: langOf(actor),
    solo: !hasMultiBrokerScope(actor),
    context: r.nextContext
  });
  const en = langOf(actor) === "en";
  const dealsContext = r.nextContext?.job === "deals_report" ? r.nextContext : null;
  if (dealsContext && r.intent === "crm_deals") {
    const followups = [];
    if (dealsContext.window?.key !== "last_month") {
      followups.push({ label: en ? "Last month" : "الشهر اللي فات", q: en ? "Last month" : "الشهر اللي فات" });
    }
    if (role === "manager" && hasMultiBrokerScope(actor) && !dealsContext.market && !dealsContext.areaQuery && !dealsContext.brokerQuery) {
      followups.push({ label: en ? "Closed deals by broker" : "الصفقات المقفولة لكل بروكر", q: en ? "Closed deals by broker" : "الصفقات المقفولة لكل بروكر" });
    }
    suggestions.splice(0, 1, ...followups);
  }
  if (r.intent === "crm_team" && isManagerOrOwner(actor) &&
      Router.classifyAssistantQuery({ text: params.text, mode: params.mode }).rankDeals &&
      Router.extractTimeWindow(params.text)?.key === "this_month") {
    suggestions.unshift({
      label: en ? "Compare with last month" : "قارن بالشهر اللي فات",
      q: en ? "Compare agency performance this month vs last month" : "قارن أداء الشركة الشهر ده بالشهر اللي فات"
    });
  }
  const again = String(params.text || "").trim();
  return { ...r, ...(!en && r.headline && { headline: rtlSafe(r.headline) }), suggestions: r.clarifyKind === "units_or_clients" ? r.suggestions : [...(r.suggestions || []), ...suggestions].filter((s) => s.q !== again).slice(0, 3) };
}

module.exports = { withAvatars, query };
