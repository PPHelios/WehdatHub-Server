// services/leadCommand.js — A typed or spoken client command in the app: the AI reads it (the bot's lead_update prompt,
// domain/leadUpdate.js) and nothing is written to any lead; POST /leads/:ref/update applies what the broker confirms.
// Names and phones are never logged. Charging: services/aiCharge.js.
"use strict";

const Charge = require("./aiCharge");
const Update = require("../domain/leadUpdate");
const Stages = require("../domain/leadStages");
const Card = require("../domain/leadCard");
const Authz = require("../lib/authz");
const Vis = require("../lib/visibility");
const Store = require("../lib/listingStore");
const LeadIntake = require("../lib/leadIntake");
const Leads = require("./leads");
const ViewGuard = require("../lib/viewGuard");
const { normalize, findMatchingBrokers } = require("../domain/assistantRouter");

const MAX_CANDIDATES = 10;

/** The leads this broker may change that the "L-0042" in the text, or the name, points at. */
async function candidatesFor(pool, broker, text, name, { details = false, closed = false } = {}) {
  const actor = Authz.isManager(broker) ? broker : { ...broker, workspace: await require("../lib/workspace").stateOf(pool, broker.agency_id, { role: broker.role }) };
  const may = (l) => Authz.canEditLead(actor, l) || Authz.canCollaborateLead(actor, l);
  const ref = Update.refIn(text);
  // Only the leads this broker may touch are read, so a big agency's newest leads never crowd out the broker's own.
  const args = [broker.agency_id];
  const refP = ref ? `$${args.push(ref)}` : null;
  const me = Authz.isManager(actor) ? null : `$${args.push(broker.id)}`;
  const mine = !me ? "" : ` AND leads.assigned_broker_id IS NOT NULL AND (leads.assigned_broker_id = ${me}
        OR EXISTS (SELECT 1 FROM brokers a WHERE a.id = leads.assigned_broker_id AND a.agency_id = leads.agency_id AND a.team_lead_id = ${me})${Authz.canCollaborateLead(actor, { agency_id: broker.agency_id, assigned_broker_id: "x", is_private: false }) ? " OR leads.is_private IS NOT TRUE" : ""})`;
  const scope = `leads.agency_id = $1 AND ${refP ? `leads.ref = ${refP}` : closed ? "TRUE" : `leads.stage NOT IN ${Stages.CLOSED_SQL}`}${mine}`;
  let found;
  if (ref) {
    const { rows } = await pool.query(`SELECT leads.*, (SELECT a.team_lead_id FROM brokers a WHERE a.id = leads.assigned_broker_id AND a.agency_id = leads.agency_id) AS assignee_team_lead_id FROM leads WHERE ${Vis.leads("leads")} AND ${scope}`, args);
    found = rows.filter(may);
  } else {
    // Names first (light rows, matched in JS), then the full rows of the few that matched.
    const { rows: names } = await pool.query(`SELECT leads.id, leads.name FROM leads WHERE ${Vis.leads("leads")} AND ${scope} ORDER BY leads.last_activity_at DESC`, args);
    let hit = name ? findMatchingBrokers(names, name) : [];
    if (!hit.length) hit = Update.namesIn(text, names);
    const top = hit.slice(0, MAX_CANDIDATES).map((l) => l.id);
    const { rows } = top.length
      ? await pool.query(`SELECT leads.*, (SELECT a.team_lead_id FROM brokers a WHERE a.id = leads.assigned_broker_id AND a.agency_id = leads.agency_id) AS assignee_team_lead_id FROM leads WHERE ${Vis.leads("leads")} AND leads.agency_id = $1 AND leads.id = ANY($2::uuid[])`, [broker.agency_id, top])
      : { rows: [] };
    found = top.map((id) => rows.find((r) => r.id === id)).filter((l) => l && may(l));
  }
  return found.slice(0, MAX_CANDIDATES).map((l) => ({
    ref: Card.refLabel(l.ref), name: l.name || "",
    ...(details ? { id: l.id, version: Number(l.version), stage: l.stage, assigned_broker_id: l.assigned_broker_id, follow_up_status: l.follow_up_status, follow_up_kind: l.follow_up_kind } : {})
  }));
}

// The client-command reader, in step with WehdatHub-App apps/mobile/src/leadCommand.ts (readLeadCommand, commandExamples).
// Read-only: it only says what the words ask for. Two wordings the app's reader rejects are read here on purpose:
// «خلي أحمد مهتم» (the word client is optional after خلي) and «Ahmed is lost because price» (a reason or note makes it a command).
const NOTE_AND = String.raw`and\s+(?:add\s+)?(?:a\s+)?note|و\s*(?:ضيف|اكتب|سجل)\s+ملاحظ[ةه]|وملاحظ[ةه]`;
const REASON = "because(?:\\s+of)?|reason|بسبب|عشان|علشان|السبب";
const NOTE = `${NOTE_AND}|add\\s+(?:a\\s+)?note|note|ملاحظ[ةه]`;
const SUFFIX_START = new RegExp(String.raw`(?:\s*[;؛,،]\s*|\s+)(?=(?:${NOTE_AND}|${REASON})(?:\s|:))|\s*[;؛,،]\s*(?=(?:${NOTE})(?:\s|:))`, "i");
const CLAUSE = new RegExp(String.raw`^(?:\s*[;؛,،]\s*|\s+)?(?:(${NOTE})|(${REASON}))(?:\s*:\s*|\s+)`, "i");
const CLAUSE_END = new RegExp(String.raw`\s*[;؛]|(?:\s*[,،])?\s+(?=(?:${NOTE_AND})(?:\s|:))`, "i");
const CLIENT_PREFIX = /^(?:lead|client|(?:ال|لل|ل)?(?:عميل|ليد))\s+/i;
const GENERIC = /^(?:the|this|that)?\s*(?:lead|client)$|^(?:ال|لل|ل)?(?:عميل|ليد)$|^(?:him|her|them)$/i;
const STAGE_WORDS = {
  new: "new", contacted: "contacted", interested: "interested", viewing: "viewing", showing: "viewing", negotiation: "negotiation", won: "won", lost: "lost", reservation: "reservation", eoi: "reservation", "future opportunity": "future_opportunity", future_opportunity: "future_opportunity", future: "future_opportunity", junk: "junk", spam: "junk",
  جديد: "new", اتكلمنا: "contacted", مهتم: "interested", معاينه: "viewing", تفاوض: "negotiation", اتقفلت: "won", ضاعت: "lost", "ما تمتش": "lost", حجز: "reservation", "فرصه مستقبليه": "future_opportunity", سبام: "junk", "غير صالح": "junk"
};
const stageOf = (word) => (Object.hasOwn(STAGE_WORDS, word) ? STAGE_WORDS[word] : undefined);
const words = (s) => normalize(s).replace(/['’]/g, "");

function leadTarget(value) {
  const whole = value.trim();
  const target = whole.replace(CLIENT_PREFIX, "").replace(/^لـ\s*/, "");
  if (/^L-\d{1,8}$/i.test(target)) return { ref: target.toUpperCase() };
  return target && !GENERIC.test(target) && !GENERIC.test(whole) && target.split(/\s+/).length <= 5
    ? { target: /^(?:client|lead)\s/i.test(whole) ? whole : target } : null;
}

/** Note and reason clauses; null when any part of the tail is not understood. */
function readSuffix(tail) {
  const out = {};
  let rest = tail;
  while (rest.trim()) {
    const head = CLAUSE.exec(rest);
    if (!head) return null;
    const key = head[1] ? "note" : "lostReason";
    const after = rest.slice(head[0].length);
    const end = CLAUSE_END.exec(after);
    const value = (end ? after.slice(0, end.index) : after).trim();
    if (!value || out[key]) return null;
    out[key] = value;
    rest = end ? after.slice(end.index) : "";
  }
  return out;
}

/** → { ref | target, stage?, note?, lostReason? } or null (a question, a search, or anything not understood). */
function readCommand(text) {
  const clean = String(text || "").trim();
  const noteOnly = /^(note(?:\s+to)?|add (?:a )?note to|(?:(?:ضيف|اكتب|سجل)\s+)?ملاحظ[ةه](\s+(?:لـ\s*|(?:ل|على|عند)\s+))?)(?:(?<=لـ\s*)|\s+|(?<=\s))(.+?)(?:\s*:\s*|\s+(?:that|إن|ان)\s+)(.+)$/is.exec(clean);
  if (noteOnly) {
    let who = noteOnly[3].trim();
    // An attached "ل" may belong to the name: search without it, and the broker picks.
    if (/[ء-ي]/.test(noteOnly[1]) && !noteOnly[2] && /^ل(?!ل?(?:عميل|ليد))(?:ـ|[ء-ي]{2}|L-)/i.test(who)) who = who.replace(/^لـ?/, "");
    const target = leadTarget(who);
    return target ? { ...target, note: noteOnly[4].trim() } : null;
  }
  const cut = SUFFIX_START.exec(clean);
  const suffix = readSuffix(cut ? clean.slice(cut.index) : "");
  if (!suffix) return null;
  const list = (cut ? clean.slice(0, cut.index) : clean).replace(/[.!؟?]+$/, "").trim().split(/\s+/);
  let stage;
  let linked = false;
  for (let k = 3; k >= 1 && !stage; k--) {
    if (list.length <= k) continue;
    const said = words(list.slice(-k).join(" "));
    const found = stageOf(said) ?? stageOf(said.replace(/^ال/, ""));
    if (found) stage = found;
    else if (stageOf(said.replace(/^(?:لل|ل)/, ""))) { stage = stageOf(said.replace(/^(?:لل|ل)/, "")); linked = true; }
    if (stage) list.splice(-k);
  }
  if (!stage) return null;
  let isForm = false;
  // "حول <client> على تفاوض": على is the connector only after حول (it is also a name: "خلي علي مهتم").
  const turns = /^(?:حول|حوّل)$/.test(words(list[0] ?? ""));
  while (list.length) {
    const last = words(list[list.length - 1]);
    if (/^(?:to|as|stage|الي|لـ|ل|ل?مرحله|للمرحله)$/.test(last) || (turns && list.length > 2 && /^(?:علي|على)$/.test(last))) linked = true;
    else if (/^(?:is|بقي|بقت)$/.test(last)) isForm = true;
    else break;
    list.pop();
  }
  const verb = /^(?:move|change|set|mark|انقل|غير|خلي|حول|حوّل)$/.exec(words(list[0] ?? ""))?.[0];
  if (verb) list.shift();
  while (list.length && /^(?:حاله|مرحله|status|stage|of)$/.test(words(list[0]))) list.shift();
  while (list.length && /^(?:status|stage)$/i.test(list[list.length - 1])) list.pop();
  const named = list.join(" ");
  const target = leadTarget(named);
  if (!target) return null;
  const clear = Boolean(target.ref) || CLIENT_PREFIX.test(named);
  if (verb === "خلي" || verb === "mark") { /* imperative: the stage connector is optional */ }
  else if (verb) { if (!linked) return null; }
  // "<two-word name> is interested" is a stage change; one word could be any phrase.
  else if (!isForm || !(clear || suffix.lostReason || suffix.note || named.split(/\s+/).length >= 2)) return null;
  if (suffix.lostReason && stage !== "lost") return null;
  return { ...target, stage, ...suffix };
}

async function fixedPreview(pool, actor, text, { en, selection }) {
  const parsed = readCommand(text);
  if (!parsed) return null;
  const reply = (headline, extra = {}) => ({ intent: "lead_command", headline, cards: [], aiUsed: false, ...extra });
  const changes = Object.fromEntries(["stage", "note", "lostReason"].filter((k) => parsed[k]).map((k) => [k, parsed[k]]));
  let target = (parsed.ref || parsed.target).trim();
  if (/(?:,|،|\s(?:and|و)\s)/i.test(target) || (target.match(/\bL-\d+\b/gi) || []).length > 1) {
    return reply(en ? "Send an update for one client at a time." : "ابعت تعديل لعميل واحد في كل مرة.");
  }
  const options = { details: true, closed: true }; // a closed namesake still makes the name ambiguous
  let candidates = await candidatesFor(pool, actor, target, target, options);
  const unprefixed = target.replace(CLIENT_PREFIX, "");
  if (unprefixed !== target && !candidates.some((candidate) => normalize(candidate.name) === normalize(target))) {
    target = unprefixed;
    candidates = await candidatesFor(pool, actor, target, target, options);
  }
  const exact = candidates.length === 1 && (normalize(candidates[0].name) === normalize(target) || /^L-\d+$/i.test(target));
  if (candidates.length && !exact && !selection) {
    return reply(en ? "Which client do you mean?" : "تقصد أنهي عميل؟", {
      awaitingSelection: true,
      choices: candidates.map((item) => ({ id: item.id, label: `${item.name} · ${Stages.stageLabel(item.stage, en ? "en" : "ar")} · ${item.ref}` }))
    });
  }
  const lead = selection ? candidates.find((item) => item.id === selection) : candidates[0];
  if (!lead) return reply(en ? "No matching client is available for this update." : "ملقيناش عميل مطابق تقدر تعدّله.");
  const label = (value) => Stages.stageLabel(value, en ? "en" : "ar");
  const summary = [lead.name ? `${lead.name} (${lead.ref})` : lead.ref, changes.stage && `${label(lead.stage)} → ${label(changes.stage)}`, changes.lostReason, changes.note].filter(Boolean).join(" · ");
  return reply(summary, {
    preview: {
      kind: "lead_update", name: lead.name || lead.ref, ...(lead.name && { ref: lead.ref }),
      title: en ? "Update the client" : "تعديل العميل", confirm: en ? "Save the change" : "احفظ التعديل", done: en ? "Change saved" : "اتحفظ التعديل",
      rows: [
        changes.stage && { label: en ? "Stage" : "المرحلة", value: `${Stages.stageLabel(lead.stage, en ? "en" : "ar")} ${en ? "→" : "←"} ${Stages.stageLabel(changes.stage, en ? "en" : "ar")}` },
        changes.lostReason && { label: en ? "Reason" : "السبب", value: changes.lostReason },
        changes.note && { label: en ? "Note" : "ملاحظة", value: changes.note }
      ].filter(Boolean)
    },
    confirmPayload: { kind: "lead_update", leadId: lead.id, expectedVersion: lead.version, changes }
  });
}

/** Throws like the AI gateway (blocked or down). → { kind: "search" } | { kind: "command", change, name?, candidates, problem?, readToken? } */
async function read(pool, AI, broker, { text, lang = "ar", voicePaid = false, now = new Date() }) {
  if (!voicePaid) await Charge.assertCredits(pool, broker);
  // The call itself is free: the action is charged below, and a "this is a search" answer is paid by the search it becomes.
  const u = await LeadIntake.extractUpdate(AI, { text, lang, focusName: null, ctx: { pool, broker, free: true, voicePaid } });
  if (u.isSearch) return { kind: "search" };
  const change = {};
  if (u.stage) change.stage = u.stage;
  if (u.note) change.note = u.note;
  if (u.stage === "lost" && u.lostReason) change.lostReason = u.lostReason;
  if (u.contacted) change.contacted = true;
  const at = u.followUp?.time ? Update.followUpAt(u.followUp) : null;
  if (at) change.followUp = { at: at.toISOString(), kind: u.followUp.kind, ...(u.followUp.unitCode ? { unitCode: u.followUp.unitCode } : {}) };
  let problem = null;
  if (u.moreClients) problem = "multiple_clients";
  else if (u.followUp && !u.followUp.time) problem = "time_missing";
  else if (at && at <= now) problem = "follow_up_past";
  else if (at && u.followUp.unitCode && !(await Store.findByCode(pool, broker.agency_id, u.followUp.unitCode))) problem = "unit_not_found";
  const out = { kind: "command", change, ...(u.leadName ? { name: u.leadName } : {}), candidates: await candidatesFor(pool, broker, text, u.leadName), ...(problem ? { problem } : {}) };
  // Nothing understood is a failed action: not charged, and no proof of payment.
  if (!Object.keys(change).length && !u.leadName) return out;
  out.readToken = Charge.readToken(broker.id);
  if (!voicePaid) await Charge.record(pool, broker, "client_command", { nonce: Charge.readNonce(out.readToken, broker.id) });
  return out;
}

/**
 * After an applied command (it has a requestId): 1 credit unless a voice note or the AI read already paid. A readToken
 * covers one apply. Without credits, or with the client AI switched off, the command was applied for free.
 */
async function chargeApply(pool, broker, { text = "", voiceToken = null, readToken = null, now = new Date() }) {
  if (voiceToken && Charge.voicePaid(voiceToken, broker.id, String(text).trim())) return;
  const nonce = readToken ? Charge.readNonce(readToken, broker.id) : null;
  if (nonce) {
    const used = await pool.query("SELECT 1 FROM operation_logs WHERE agency_id = $1 AND operation_type = 'client_command' AND metadata->>'used' = $2 LIMIT 1", [broker.agency_id, nonce]);
    if (!used.rows.length) return Charge.record(pool, broker, "client_command", { used: nonce, free: true });
  }
  if (!(await require("./aiSwitches").isOn(pool, broker.agency_id, "clients_text"))) return;
  try {
    await require("./billing").reserveAgencyCredits(pool, {
      agencyId: broker.agency_id,
      brokerId: broker.id,
      credits: await require("./credits").creditsFor(pool, "text"),
      now,
      runner: async (client) => {
        if (ViewGuard.active()) return;
        await client.query(
          "INSERT INTO operation_logs (agency_id, broker_id, operation_type, status, model_used, estimated_cost_usd, metadata, created_at) VALUES ($1, $2, 'client_command', 'success', 'action', 0, '{}'::jsonb, $3)",
          [broker.agency_id, broker.id, now.toISOString()]
        );
      }
    });
  } catch (err) {
    if (err.code) return;
    throw err;
  }
}

module.exports = { read, chargeApply, candidatesFor, fixedPreview, readCommand };
